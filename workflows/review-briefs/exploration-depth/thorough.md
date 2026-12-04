This repository's reviews are set to thorough. Its operator wants the change's effects followed as far as they reach, and accepts a wider plan and a longer review to get that.

Before you decide that a concern has no work, follow the change outward: past the code that uses it directly to what depends on that code, and to the tests, configuration, documents and deployment files that assume the behaviour it alters. A concern whose ground the change reaches only at that distance has real work, and its unit's `concern` sentence says where that work lies.

The reading this review asks of a specialist is close attention to every changed hunk and to what surrounds it: the callers and readers of the changed code, the code beside it that does the same kind of thing, and the history of the lines it replaces. Give an engaged concern a second specialist, and more as the change grows, whenever one could get through the whole change only by skimming some of it or of those surroundings, so that each can read its share and what surrounds it closely.

Every unit still earns its dispatch by work you can name. The setting widens where you look for that work, and it makes no concern a default.
