"""Build the pinned PaperMod site, preserving the existing dist/ output path."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tomllib
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
VERSION = (ROOT / '.hugo-version').read_text().strip()
CONFIG = tomllib.loads((ROOT / 'hugo.toml').read_text())
SITE_URL = os.environ.get('SITE_URL', CONFIG['baseURL']).rstrip('/') + '/'
parsed = urlparse(SITE_URL)
if parsed.scheme not in {'http', 'https'} or not parsed.netloc or parsed.query or parsed.fragment:
    raise ValueError('SITE_URL must be an absolute HTTP(S) URL without a query or fragment')

binary = ROOT / '.tools' / 'hugo'
if not binary.is_file():
    subprocess.run([sys.executable, str(ROOT / 'scripts/install_hugo.py')], check=True)
version = subprocess.check_output([str(binary), 'version'], text=True)
if not version.startswith(f'hugo v{VERSION}-') and not version.startswith(f'hugo v{VERSION} '):
    raise RuntimeError(f'Expected Hugo {VERSION}; run python3 scripts/install_hugo.py')
if not (ROOT / 'themes/PaperMod/layouts/baseof.html').is_file():
    raise RuntimeError('Initialize the theme: git submodule update --init --recursive')

output = ROOT / CONFIG['publishDir']
if output.exists():
    shutil.rmtree(output)
subprocess.run([str(binary), '--source', str(ROOT), '--baseURL', SITE_URL,
                '--gc', '--minify', '--panicOnWarning'], check=True)
