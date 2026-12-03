"""Install the offline RU/EN models or translate one UTF-8 chat message."""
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
PYTHON = ROOT / "venv" / "Scripts" / "python.exe"


def model_dir(pair):
    return ROOT / "models" / pair


def install():
    ROOT.mkdir(parents=True, exist_ok=True)
    if not PYTHON.is_file():
        venv.EnvBuilder(with_pip=True).create(ROOT / "venv")
    subprocess.run([str(PYTHON), "-m", "pip", "install", "--only-binary=:all:",
                    "ctranslate2==4.9.1", "sentencepiece==0.2.3"], check=True)
    for pair in PAIRS:
        target = model_dir(pair)
        if target.is_dir():
            continue
        target.parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT) as temp:
            archive = Path(temp) / "download.zip"
            url = f"https://data.argosopentech.com/argospm/v1/translate-{pair}-1_9.argosmodel"
            print(f"Downloading {pair}...", flush=True)
            with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as out:
                shutil.copyfileobj(response, out)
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
            for name in ("model/model.bin", "sentencepiece.model"):
                if not (ready / name).is_file():
                    raise ValueError(f"Missing {name}")
            ready.rename(target)


def translate(pair):
    import ctranslate2
    import sentencepiece
    directory = model_dir(pair)
    tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(directory / "sentencepiece.model"))
    translator = ctranslate2.Translator(str(directory / "model"), device="cpu", intra_threads=2)
    lines = sys.stdin.buffer.read().decode("utf-8").splitlines()
    result = []
    for line in lines:
        tokens = tokenizer.encode(line, out_type=str)
        if not tokens:
            result.append("")
            continue
        batches = [tokens[i:i+200] for i in range(0, len(tokens), 200)]
        predictions = translator.translate_batch(batches, beam_size=2, max_decoding_length=420)
        result.append(" ".join(tokenizer.decode(item.hypotheses[0]) for item in predictions))
    sys.stdout.buffer.write("\n".join(result).encode("utf-8"))


if __name__ == "__main__":
    if sys.argv[1:] == ["install"]:
        install()
    elif len(sys.argv) == 2 and sys.argv[1] in PAIRS:
        translate(sys.argv[1])
    else:
        sys.exit("Usage: python local-translate.py install | ru_en | en_ru")
