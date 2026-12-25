"""Makes an Anki base folder that starts without asking anything.

Usage: python seed.py <base folder>   (run with QT_QPA_PLATFORM=offscreen)

A new base folder shows a modal language dialog on first run, unless the
profile manager already has its settings; this sets the language and creates
the profile "Test". No pm.save(): it fails while no profile is open.
It also turns FSRS on for that profile's collection, as the script requires.
"""

import sys

from anki.collection import Collection
from aqt.profiles import ProfileManager

pm = ProfileManager(ProfileManager.get_created_base_folder(sys.argv[1]))
pm.setupMeta()
pm.setLang("en_US")
pm.create("Test")

# The profile's folder is only made once the profile is opened.
pm.openProfile("Test")
col = Collection(pm.collectionPath())
col.set_config("fsrs", True)
col.close()
