"""Package only the distributable connector files, with reproducible contents and permissions."""
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
dest = root / 'public' / 'downloads' / 'cloudhand-connector.zip'
files = ('connector.py', 'notes_cursor.py', 'ocu_notes.py', 'power.py', 'Set Up CloudHand.command', 'Set Up CloudHand.cmd',
         'Share a text file.command', 'Share a text file.cmd', 'README.md')
dest.parent.mkdir(parents=True, exist_ok=True)
with NamedTemporaryFile(dir=dest.parent, delete=False) as temporary:
    archive_path = Path(temporary.name)
try:
    with ZipFile(archive_path, 'w') as archive:
        for name in files:
            source = root / 'connector' / name
            entry = ZipInfo('CloudHand Connector/' + name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.compress_type = ZIP_DEFLATED
            entry.external_attr = (0o100755 if name.endswith('.command') else 0o100644) << 16
            archive.writestr(entry, source.read_bytes())
    archive_path.chmod(0o644)
    archive_path.replace(dest)
finally:
    archive_path.unlink(missing_ok=True)
