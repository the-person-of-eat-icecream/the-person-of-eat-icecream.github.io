"""Download the pinned official Hugo binary and verify its SHA-256 checksum."""
import hashlib
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
VERSION = (ROOT / '.hugo-version').read_text().strip()
TOOLS = ROOT / '.tools'
TOOLS.mkdir(exist_ok=True)
system = platform.system()
machine = platform.machine().lower()
if system == 'Darwin':
    filename = f'hugo_{VERSION}_darwin-universal.pkg'
elif system == 'Linux' and machine in {'x86_64', 'amd64', 'aarch64', 'arm64'}:
    arch = 'amd64' if machine in {'x86_64', 'amd64'} else 'arm64'
    filename = f'hugo_{VERSION}_linux-{arch}.tar.gz'
else:
    raise SystemExit(f'Unsupported platform: {system}/{machine}. Install Hugo {VERSION} in .tools/hugo.')
base = f'https://github.com/gohugoio/hugo/releases/download/v{VERSION}/'


def download(name):
    with urlopen(Request(base + name, headers={'User-Agent': 'paper-blog-builder'}), timeout=120) as response:
        return response.read()


checksums = download(f'hugo_{VERSION}_checksums.txt').decode()
expected = next(line.split()[0] for line in checksums.splitlines() if line.split()[-1] == filename)
payload = download(filename)
if hashlib.sha256(payload).hexdigest() != expected:
    raise RuntimeError('Hugo checksum verification failed')
with tempfile.TemporaryDirectory(prefix='hugo-install-') as directory:
    temporary = Path(directory)
    archive = temporary / filename
    archive.write_bytes(payload)
    if system == 'Darwin':
        expanded = temporary / 'package'
        subprocess.run(['pkgutil', '--expand-full', str(archive), str(expanded)], check=True)
        source = next(p for p in expanded.rglob('hugo') if p.is_file())
        shutil.copy2(source, TOOLS / 'hugo')
    else:
        with tarfile.open(archive) as package:
            member = next(m for m in package.getmembers() if m.name.removeprefix('./') == 'hugo')
            with package.extractfile(member) as source, (TOOLS / 'hugo').open('wb') as target:
                shutil.copyfileobj(source, target)
(TOOLS / 'hugo').chmod(0o755)
print(f'Installed verified Hugo {VERSION}: {TOOLS / "hugo"}')
