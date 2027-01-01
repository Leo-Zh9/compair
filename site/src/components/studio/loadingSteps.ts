/** The loading bar has one size. A step says what is being done in at most this many characters. */
export const LONGEST = { full: 30, phone: 20 };

type Words = [full: string, phone: string];

// What the reader reports, and what the bar says.
const STEPS: [RegExp, (...found: string[]) => Words][] = [
  [/^Initializing viewport/, () => ["Preparing the view…", "Preparing view…"]],
  [/^Loading assembly/, () => ["Loading the model…", "Loading model…"]],
  [/^Resolving GitHub PR/, () => ["Finding the pull request…", "Finding PR…"]],
  [/^Loading PR/, () => ["Loading the pull request…", "Loading PR…"]],
  [/^Preparing reader/, () => ["Getting ready…", "Getting ready…"]],
  [/^Reading files/, () => ["Opening your files…", "Opening files…"]],
  [/^Planning STEP split/, () => ["Finding the parts…", "Finding parts…"]],
  [/^Reading (old|new) revision \((\d+)\/(\d+)/, (which, n, all) => [`Reading ${which} file, ${n} of ${all}…`, `${which === "old" ? "Old" : "New"} file, ${n}/${all}…`]],
  [/^Reading the (old|new) revision… A file/, (which) => [`Reading a large ${which} file…`, `Large ${which} file…`]],
  [/^Reading the (old|new) revision/, (which) => [`Reading the ${which} file…`, `Reading ${which} file…`]],
  [/^Stitching assembly/, () => ["Putting the parts together…", "Joining parts…"]],
  [/^Comparing revisions/, () => ["Comparing the files…", "Comparing files…"]],
  [/^Looking closely/, () => ["Checking the changed parts…", "Checking changes…"]],
  [/^Refining (old|new) revision \((\d+)\/(\d+)/, (_, n, all) => [`Checking changes, ${n} of ${all}…`, `Checking, ${n}/${all}…`]],
];

export function loadingStep(message: string): Words {
  for (const [pattern, words] of STEPS) {
    const found = pattern.exec(message);
    if (found) return words(...found.slice(1));
  }
  return ["Working…", "Working…"];
}
