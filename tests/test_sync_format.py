"""Offline tests. Simulate Git reads without creating commits, refs or remotes."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import sync_format as sf


class SyncTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        workspace = Path(temp.name).resolve()
        self.px = workspace / "Panetix"
        self.afx = workspace / "AnimateFX"
        self.lock = self.px / sf.LOCK
        self.head = "a" * 64
        self.original = {
            sf.FILES[0]: b'const FORMAT_VERSION = "1.0";\n',
            sf.FILES[1]: b"// shared tests\n",
        }
        for root in (self.px, self.afx):
            for name, data in self.original.items():
                (root / name).parent.mkdir(parents=True)
                (root / name).write_bytes(data)
        (self.px / "web/player.js").write_text('const VERSION = "1.0.8";')
        self.origin = b"https://github.com/Animatic-Labs/AnimateFX.git"
        self.stored = {self.head: self.original}
        git = patch.object(sf, "git", side_effect=self.git_read)
        git.start()
        self.addCleanup(git.stop)
        sf.sync(self.px)

    def git_read(self, repo, op, *args):
        if op == "rev-parse" and args == ("--show-prefix",):
            return b""
        self.assertEqual(repo, self.afx)
        if op == "config":
            return self.origin
        if op == "rev-parse":
            self.assertEqual(args[0], "--verify")
            if args[1] == "HEAD^{commit}":
                return self.head.encode()
            self.assertEqual(args[1], "refs/tags/v1.0.9^{commit}")
            return b"b" * 64
        if op == "ls-tree":
            return b"".join(b"100644 blob abcd\t" + name.encode() + b"\0" for name in sf.FILES)
        if op == "cat-file":
            oid, name = args[1].split(":")
            return self.stored[oid][name]
        self.fail(op)

    def snapshot(self):
        return {p.relative_to(self.px): (p.read_bytes(), p.stat().st_mtime_ns)
                for p in self.px.rglob("*") if p.is_file()}

    def modify_source(self):
        for name, data in self.original.items():
            (self.afx / name).write_bytes(data + b"// local\n")

    def test_check_and_noop_leave_all_files_untouched(self):
        before = self.snapshot()
        self.head = "c" * 64
        self.stored[self.head] = self.original
        (self.afx / "web/editor.js").write_text("// Z changed")
        sf.sync(self.px, check=True)
        sf.sync(self.px)
        self.assertEqual(before, self.snapshot())
        self.modify_source()
        with self.assertRaisesRegex(sf.SyncError, "format.test.cjs"):
            sf.sync(self.px, check=True)
        self.assertEqual(before, self.snapshot())

    def test_local_then_confirm_commit(self):
        self.modify_source()
        sf.sync(self.px)
        lock = json.loads(self.lock.read_bytes())
        self.assertEqual(lock["kind"], "working-tree")
        self.assertIsNone(lock["commit"])
        self.assertEqual(lock["base_commit"], self.head)
        sf.sync(self.px, check=True)
        with self.assertRaises(sf.SyncError):
            sf.sync(self.px, check=True, locked=True)
        self.head = "d" * 64
        self.stored[self.head] = {name: (self.afx / name).read_bytes() for name in sf.FILES}
        sf.sync(self.px)
        self.assertEqual(json.loads(self.lock.read_bytes())["commit"], self.head)
        with patch.object(sf, "git", side_effect=AssertionError):
            sf.sync(self.px, check=True, locked=True)

    def test_tag_uses_both_blobs_and_ignores_worktree(self):
        self.modify_source()
        tagged = {name: data + b"// tagged\n" for name, data in self.original.items()}
        self.stored["b" * 64] = tagged
        sf.sync(self.px, tag="v1.0.9")
        for name, data in tagged.items():
            self.assertEqual((self.px / name).read_bytes(), data)
        lock = json.loads(self.lock.read_bytes())
        self.assertEqual(lock["commit"], "b" * 64)
        self.assertEqual(lock["tag"], "v1.0.9")
        sf.sync(self.px, tag="v1.0.9", check=True)
        lock["commit"] = self.head
        self.lock.write_text(json.dumps(lock))
        with self.assertRaisesRegex(sf.SyncError, "другой коммит"):
            sf.sync(self.px, tag="v1.0.9", check=True)

    def test_legacy_codec_and_crlf_rejected_without_writes(self):
        before = self.snapshot()
        for content in (b'const VERSION = "1.0.2";', b'const FORMAT_VERSION = "1.0";\r\n'):
            (self.afx / sf.FILES[0]).write_bytes(content)
            with self.assertRaises(sf.SyncError):
                sf.sync(self.px)
            self.assertEqual(before, self.snapshot())

    def test_manual_edit_and_missing_lock_block_replacement(self):
        (self.px / sf.FILES[1]).write_text("// preserve")
        for missing in (False, True):
            if missing:
                self.lock.unlink()
            before = self.snapshot()
            with self.assertRaisesRegex(sf.SyncError, "format.test.cjs"):
                sf.sync(self.px)
            self.assertEqual(before, self.snapshot())

    def test_reject_untrusted_origin_invalid_tag_and_format(self):
        before = self.snapshot()
        with self.assertRaises(sf.SyncError):
            sf.sync(self.px, tag="../main")
        (self.afx / sf.FILES[0]).write_text('const FORMAT_VERSION = "1.1";')
        with self.assertRaisesRegex(sf.SyncError, "несовместим"):
            sf.sync(self.px)
        self.origin = b"https://github.com/example/AnimateFX"
        with self.assertRaisesRegex(sf.SyncError, "origin"):
            sf.sync(self.px)
        self.assertEqual(before, self.snapshot())

    def test_only_allowlisted_paths(self):
        lock = json.loads(self.lock.read_bytes())
        lock["sha256"]["../extra"] = "0" * 64
        self.lock.write_text(json.dumps(lock))
        with self.assertRaisesRegex(sf.SyncError, "список"):
            sf.sync(self.px)
        with patch.object(Path, "resolve", return_value=self.px):
            with self.assertRaises(sf.SyncError):
                sf.regular(self.afx / sf.FILES[0])

    def test_rollback_when_second_file_or_manifest_cannot_be_replaced(self):
        self.modify_source()
        replace = os.replace
        for fail_on in (sf.FILES[1], sf.LOCK):
            def fail(src, dst):
                if dst == self.px / fail_on:
                    raise PermissionError("simulated")
                replace(src, dst)

            with self.subTest(fail_on=fail_on), patch.object(sf.os, "replace", side_effect=fail):
                before = self.snapshot()
                with self.assertRaises(PermissionError):
                    sf.sync(self.px)
                self.assertEqual({k: v[0] for k, v in before.items()},
                                 {k: v[0] for k, v in self.snapshot().items()})
                self.assertFalse(list(self.px.glob(".format-stage-*")))
