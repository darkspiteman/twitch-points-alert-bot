"""Install the offline RU/EN models or translate one UTF-8 chat message."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import venv
import zipfile

ROOT = Path(os.environ.get("TAB_TRANSLATE_DIR") or Path(os.environ["LOCALAPPDATA"]) / "TwitchAlertBot" / "translation")
PAIRS = ("ru_en", "en_ru")
ARCHIVES = {
    "ru_en": (156239112, "e9ba8bf722d10a4a4c39f74289d5938fd47eac08dbe4ed0afd22d89445a5c3ac"),
    "en_ru": (195746693, "591d743ae103752b88ffc38785c50421320f4eff93c8967e0d3d2e14d4e27811"),
}
PYTHON = ROOT / "venv" / "Scripts" / "python.exe"


def model_dir(pair):
    return ROOT / "models" / pair


def report(step, downloaded=0, total=0):
    print(json.dumps(dict(step=step, downloaded=downloaded, total=total)), flush=True)


def install_deps(python):
    env = {k: v for k, v in os.environ.items() if not k.startswith("PIP_")}
    env["PIP_CONFIG_FILE"] = os.devnull
    subprocess.run([str(python), "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
                    "install", "--index-url", "https://pypi.org/simple", "--no-input",
                    "--only-binary=:all:", "--require-hashes", "--no-cache-dir", "--no-compile",
                    "-r", str(Path(__file__).with_name("translation-requirements.txt"))],
                   check=True, stdout=sys.stderr, env=env, timeout=1200)


def check_model(directory, pair):
    text = "Thank you" if pair == "en_ru" else "Спасибо"
    result = translate_text(directory, text).strip()
    if not result or result.casefold() == text.casefold():
        raise ValueError(f"Model unavailable: {pair}")


def install_models():
    for pair in PAIRS:
        target = model_dir(pair)
        if target.is_dir():
            try:
                check_model(target, pair)
                continue
            except (OSError, RuntimeError, ValueError):
                pass
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT, prefix="install-model-", ignore_cleanup_errors=True) as temp:
            archive = Path(temp) / "download.zip"
            url = f"https://data.argosopentech.com/argospm/v1/translate-{pair}-1_9.argosmodel"
            size, expected_hash = ARCHIVES[pair]
            digest = hashlib.sha256()
            received = 0
            report(pair, received, size)
            with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as out:
                while chunk := response.read(1024 * 1024):
                    received += len(chunk)
                    if received > size:
                        raise ValueError("Unexpected model size")
                    digest.update(chunk)
                    out.write(chunk)
                    report(pair, received, size)
            if received != size or digest.hexdigest() != expected_hash:
                raise ValueError("Invalid model download")
            report("unpack")
            ready = Path(temp) / "ready"
            ready.mkdir()
            with zipfile.ZipFile(archive) as source:
                for entry in source.infolist():
                    parts = Path(entry.filename).parts[1:]
                    if not parts or entry.is_dir():
                        continue
                    if parts[0] != "model" and parts != ("sentencepiece.model",):
                        continue
                    dest = ready.joinpath(*parts).resolve()
                    if not dest.is_relative_to(ready.resolve()):
                        raise ValueError("Invalid archive path")
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with source.open(entry) as src, dest.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
            check_model(ready, pair)
            previous = Path(temp) / "previous"
            if target.exists():
                target.rename(previous)
            try:
                ready.rename(target)
            except OSError:
                if previous.exists():
                    previous.rename(target)
                raise


_CACHE = {}


def _get_pair(directory):
    key = str(directory)
    pair = _CACHE.get(key)
    if pair is None:
        import ctranslate2
        import sentencepiece
        tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(directory / "sentencepiece.model"))
        translator = ctranslate2.Translator(str(directory / "model"), device="cpu", intra_threads=2)
        pair = (tokenizer, translator)
        _CACHE[key] = pair
    return pair


def translate_text(directory, text):
    tokenizer, translator = _get_pair(directory)
    lines = text.splitlines()
    result = []
    for line in lines:
        tokens = tokenizer.encode(line, out_type=str)
        if not tokens:
            result.append("")
            continue
        batches = [tokens[i:i+200] for i in range(0, len(tokens), 200)]
        predictions = translator.translate_batch(batches, beam_size=2, max_decoding_length=420)
        result.append(" ".join(tokenizer.decode(item.hypotheses[0]) for item in predictions))
    return "\n".join(result)


def serve():
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            pair = req.get("pair")
            text = req.get("text")
            if pair not in PAIRS or not isinstance(text, str) or len(text) > 10000:
                raise ValueError("Invalid translation request")
            translated = translate_text(model_dir(pair), text)
            resp = {"id": req_id, "text": translated}
        except Exception as exc:
            resp = {"id": req_id, "error": str(exc)}
        sys.stdout.buffer.write((json.dumps(resp, ensure_ascii=False) + "\n").encode("utf-8"))
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    if sys.argv[1:] == ["install"]:
        ROOT.mkdir(parents=True, exist_ok=True)
        if not PYTHON.is_file():
            venv.EnvBuilder(with_pip=True).create(ROOT / "venv")
        install_deps(PYTHON)
        subprocess.run([str(PYTHON), "-I", __file__, "models"], check=True)
    elif sys.argv[1:] == ["deps"]:
        # Microsoft's appx is a ZIP64 archive. Install only the app-local C++ runtime DLLs.
        with zipfile.ZipFile(ROOT / ".install-runtime" / "vclibs.appx") as archive:
            for name in ("concrt140.dll", "vcomp140.dll", "msvcp140.dll", "msvcp140_1.dll",
                         "msvcp140_2.dll", "msvcp140_atomic_wait.dll", "msvcp140_codecvt_ids.dll"):
                archive.extract(name, Path(sys.executable).parent)
        install_deps(sys.executable)
    elif sys.argv[1:] == ["models"]:
        install_models()
    elif sys.argv[1:] == ["check"]:
        for pair in PAIRS:
            check_model(model_dir(pair), pair)
    elif sys.argv[1:] == ["serve"]:
        serve()
    elif len(sys.argv) == 2 and sys.argv[1] in PAIRS:
        result = translate_text(model_dir(sys.argv[1]), sys.stdin.buffer.read().decode("utf-8"))
        sys.stdout.buffer.write(result.encode("utf-8"))
    else:
        sys.exit("Usage: python local-translate.py install | deps | models | check | serve | ru_en | en_ru")
