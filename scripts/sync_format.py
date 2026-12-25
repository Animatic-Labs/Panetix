"""Copy the shared format and tests from the trusted sibling AnimateFX clone."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
FILES = ("web/ppaaaaa.js", "tests/format.test.cjs")
LOCK = "format-source.json"
SOURCE = "Animatic-Labs/AnimateFX"
TAG = re.compile(r"v(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}")
OID = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")


class SyncError(Exception):
    pass


def regular(path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or path.resolve(strict=True) != path
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise SyncError(f"Небезопасный путь: {path}")
    return path.read_bytes()


def git(repo, *args):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="")
    result = subprocess.run(
        ["git", "--no-replace-objects", "-C", str(repo), *args],
        capture_output=True, env=env, timeout=30,
    )
    if result.returncode:
        raise SyncError(f"{repo.name}: не удалось выполнить git {args[0]}. "
                        "Проверьте наличие клона, локального тега и объектов Git.")
    return result.stdout


def require_repo(repo):
    if repo.resolve(strict=True) != repo or git(repo, "rev-parse", "--show-prefix").strip():
        raise SyncError(f"Ожидался корень локального репозитория: {repo}")


def git_files(repo, commit):
    tree = git(repo, "ls-tree", "-r", "-z", commit, "--", *FILES)
    stored = {}
    for entry in tree.split(b"\0"):
        if not entry:
            continue
        header, name = entry.decode().split("\t", 1)
        if name not in FILES or not header.startswith("100644 blob "):
            raise SyncError(f"Неверный тип файла в Git: {name}")
        stored[name] = git(repo, "cat-file", "blob", commit + ":" + name)
    if stored.keys() != set(FILES):
        raise SyncError(f"{commit}: в коммите нет полного набора файлов формата.")
    return stored


def source_files(repo, tag):
    require_repo(repo)
    origin = git(repo, "config", "--local", "--get", "remote.origin.url").decode().strip()
    if not re.fullmatch(r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)"
                        r"Animatic-Labs/AnimateFX(?:\.git)?/?", origin, re.I):
        raise SyncError(f"Ожидался origin {SOURCE} в {repo}")
    if tag is not None and not TAG.fullmatch(tag):
        raise SyncError("Ожидается локальный тег vX.Y.Z.")
    ref = "HEAD" if tag is None else "refs/tags/" + tag
    commit = git(repo, "rev-parse", "--verify", ref + "^{commit}").decode().strip()
    if not OID.fullmatch(commit):
        raise SyncError("Некорректный идентификатор коммита.")
    stored = git_files(repo, commit)

    data = stored if tag else {name: regular(repo / name) for name in FILES}
    if any(not content.strip() or b"\r" in content or b"\0" in content for content in data.values()):
        raise SyncError("Проверьте содержимое обоих файлов AFX и окончания строк LF.")
    if data != stored:
        return data, {"kind": "working-tree", "commit": None, "base_commit": commit}
    if tag:
        return data, {"kind": "tag", "commit": commit, "tag": tag}
    return data, {"kind": "commit", "commit": commit}


def format_version(codec, player):
    versions = re.findall(r'^\s*const FORMAT_VERSION = "([0-9]+\.[0-9]+)";', codec.decode(), re.M)
    programs = re.findall(r'^\s*const VERSION = "([0-9.]+)";', player.decode(), re.M)
    if len(versions) != 1 or len(programs) != 1 or not TAG.fullmatch("v" + programs[0]):
        raise SyncError("Проверьте FORMAT_VERSION кодека и VERSION проигрывателя. "
                        "Старые кодеки до разделения версий не поддерживаются.")
    if versions[0] != programs[0].rsplit(".", 1)[0]:
        raise SyncError(f"Формат {versions[0]} несовместим с Panetix {programs[0]}.")
    return versions[0]


def hashes(files):
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}


def read_lock(raw, current):
    lock = json.loads(raw)
    if not isinstance(lock, dict) or lock.get("source") != SOURCE or lock.get("schema") != 1:
        raise SyncError(f"Неверный источник или схема в {LOCK}.")
    kind = lock.get("kind")
    oid = lock.get("base_commit") if kind == "working-tree" else lock.get("commit")
    if (kind not in ("working-tree", "commit", "tag")
            or not isinstance(oid, str) or not OID.fullmatch(oid)
            or (kind == "working-tree" and lock.get("commit") is not None)
            or (kind == "tag" and (not TAG.fullmatch(str(lock.get("tag")))
                                   or lock["tag"][1:].rsplit(".", 1)[0] != lock.get("format")))):
        raise SyncError(f"Проверьте происхождение файлов в {LOCK}.")
    expected = lock.get("sha256")
    if not isinstance(expected, dict) or set(expected) != set(FILES):
        raise SyncError(f"Неверный список файлов в {LOCK}.")
    changed = [name for name, digest in hashes(current).items() if digest != expected[name]]
    if changed:
        raise SyncError("Копии PX изменены вручную или повреждены: " + ", ".join(changed)
                        + ". Сохраните правки и проверьте git diff и " + LOCK + ".")
    return lock


def install(root, before, after):
    changed = [name for name in after if before.get(name) != after[name]]
    if not changed:
        return
    with TemporaryDirectory(dir=root, prefix=".format-stage-") as tmp:
        stage = Path(tmp)
        for name in changed:
            file = stage / name
            file.parent.mkdir(exist_ok=True)
            file.write_bytes(after[name])
            if regular(file) != after[name]:
                raise SyncError(f"Ошибка подготовки {name}")
        replaced = []
        try:
            for name in changed:
                target = root / name
                if name in before and regular(target) != before[name]:
                    raise SyncError(f"Файл изменился во время синхронизации: {name}")
                if name not in before:
                    with target.open("xb") as stream:
                        replaced.append(name)
                        stream.write(after[name])
                else:
                    os.replace(stage / name, target)
                    replaced.append(name)
            for name, data in after.items():
                if regular(root / name) != data:
                    raise SyncError(f"Ошибка итоговой проверки {name}")
        except BaseException:
            for name in reversed(replaced):
                if name not in before:
                    (root / name).unlink()
                else:
                    backup = stage / name
                    backup.write_bytes(before[name])
                    os.replace(backup, root / name)
            raise


def sync(root, *, tag=None, check=False, locked=False):
    current = {name: regular(root / name) for name in FILES}
    player = regular(root / "web/player.js")
    try:
        raw = regular(root / LOCK)
    except FileNotFoundError:
        if check or locked:
            raise SyncError(f"Отсутствует {LOCK}.")
        raw = None
    previous = read_lock(raw, current) if raw is not None else None
    if locked:
        version = format_version(current[FILES[0]], player)
        if previous["kind"] == "working-tree" or previous.get("format") != version:
            raise SyncError("Для выпуска нужны проверенные копии из коммита AFX.")
        return "Проверены локальные копии PX и запись происхождения."

    require_repo(root)
    files, origin = source_files(root.parent / "AnimateFX", tag)
    version = format_version(files[FILES[0]], player)
    if tag and tag[1:].rsplit(".", 1)[0] != version:
        raise SyncError("Версия тега AFX не соответствует формату.")
    if tag and previous and previous.get("tag") == tag and previous["commit"] != origin["commit"]:
        raise SyncError(f"Тег {tag} указывает на другой коммит. Проверьте источник.")
    changed = [name for name in FILES if current[name] != files[name]]
    if not previous and changed:
        raise SyncError(f"Без {LOCK} нельзя заменить отличающиеся файлы: " + ", ".join(changed))
    if changed and check:
        raise SyncError("Отличаются от AFX: " + ", ".join(changed))

    # A new application-only commit does not change the origin of identical bytes.
    if previous and not changed and previous.get("format") == version:
        if previous["kind"] != "working-tree" and (not tag or check):
            if previous["commit"] != origin["commit"]:
                if git_files(root.parent / "AnimateFX", previous["commit"]) != files:
                    raise SyncError(f"Коммит из {LOCK} не подтверждает содержимое файлов.")
            return "Файлы совпадают. Обновление не требуется."
        if previous["kind"] == "working-tree" and origin["kind"] == "working-tree":
            return "Файлы совпадают с рабочей копией AFX без подтверждённого коммита."
        if tag and previous.get("commit") == origin["commit"] and previous.get("tag") == tag:
            return f"Файлы совпадают с {tag}."
    if check:
        raise SyncError(f"Обновите происхождение в {LOCK} для выбранного источника.")
    lock = {"schema": 1, "source": SOURCE, "format": version, **origin, "sha256": hashes(files)}
    before = dict(current)
    if raw is not None:
        before[LOCK] = raw
    install(root, before, {**files, LOCK: (json.dumps(lock, indent=2) + "\n").encode()})
    return f"Синхронизировано из AFX ({origin['kind']}): " + ", ".join(changed + [LOCK])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--local", action="store_true", help="Рабочая папка ../AnimateFX")
    mode.add_argument("--tag", help="Существующий локальный тег AnimateFX vX.Y.Z")
    mode.add_argument("--locked", action="store_true", help="Проверка PX без соседнего клона")
    parser.add_argument("--check", action="store_true", help="Только проверка, по умолчанию с рабочим AFX")
    args = parser.parse_args()
    if args.locked and not args.check:
        parser.error("--locked требует --check")
    if not (args.check or args.local or args.tag is not None):
        parser.error("Укажите --local, --tag vX.Y.Z или --check")
    try:
        print(sync(ROOT, tag=args.tag, check=args.check, locked=args.locked))
    except (SyncError, OSError, ValueError, subprocess.TimeoutExpired) as exc:
        print(f"Ошибка: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
