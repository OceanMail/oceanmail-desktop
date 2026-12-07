#!/usr/bin/env python3
"""Write distribution/distribution.ini into the unpacked Thunderbird.

Usage: distribution.py <thunderbird dir> <version>

This is the only change the package build makes inside the bundled
Thunderbird folder, apart from distribution/policies.json. Mozilla's own
files (omni.ja, application.ini, chrome/icons, the binaries) are left
byte-for-byte as Mozilla shipped them, so Mozilla's signed partial update
patches still apply (proposed ADR in oceanmail-project: Desktop updates
through Mozilla's updater and an OceanMail update server). The
distribution folder is not part of Mozilla's update payload.

Consequence: window titles, menus and the About window keep Thunderbird's
own names; the About window shows the line below under the version.
"""
import sys
from pathlib import Path

if len(sys.argv) != 3:
    sys.exit(__doc__)
tb, version = Path(sys.argv[1]), sys.argv[2]
if not (tb / "application.ini").is_file():
    sys.exit(f"distribution.py: {tb} is not an unpacked Thunderbird (no application.ini)")
dist = tb / "distribution"
dist.mkdir(exist_ok=True)
(dist / "distribution.ini").write_text(
    "[Global]\n"
    "id=oceanmail-desktop\n"
    f"version={version}\n"
    f"about=OceanMail Desktop {version}\n"
)
print("distribution.py: wrote distribution.ini")
