// What the model is told about answering. The same text as in snap2txt/prompt.py.

export const RULES = `## How to answer with changes

Explain as you like, but write every change to a file as a block like the ones below. A program reads them, so keep the marker lines exactly as they are. Put each block into a code block of its own.

To change a part of a file, quote the lines to replace:

@@snap edit path/to/file.ext
@@find
whole lines, copied exactly from the current file
@@replace
the lines that take their place
@@end

To add or replace a whole file, or to delete one:

@@snap create path/to/new.ext
all of its lines
@@end

@@snap rewrite path/to/file.ext
all of its lines, nothing left out
@@end

@@snap delete path/to/old.ext
@@end

- The lines after @@find must occur in the file exactly once. Quote more lines around them if they repeat.
- One edit block may hold several @@find / @@replace pairs, in the order of the file. A single @@end closes the block.
- Never shorten code with "..." or "the rest stays the same".
- If a line of the file itself reads like a marker, put one more @ in front of it.
- To see a file that is not included, ask for it by its path.
`;
