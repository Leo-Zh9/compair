# Evidence continuity

A second review can compare the original pull request base to the current head,
and separately compare a reviewer-selected prior head to the current head. The
first report stays authoritative for scope; the second directs attention to
changes since the selected point. A successful CI run is not a review decision.

`site/src/lib/reviewContinuity.ts` defines the first, deliberately conservative
receipt contract. It is not yet connected to the Action or browser.

- Receipts identify an overall report, repository, pull request, merge base,
  head, exact reader/build hash, explicit units, threshold, precision, and a
  scope fingerprint. A future producer must bind the effective path selection,
  reader policy, and included/excluded scope in the latter fingerprint.
- Each paired file records both source paths, actual resolved byte hashes and
  lengths, verified dependency closures, mode, coverage and a canonical digest
  of the normalized evidence. Resolve LFS and check its declared digest and size
  before pinning. A pointer is not the model. Do not claim verified closure if
  a reader follows references that are not pinned.
- Only a locally and explicitly selected previous review can serve as the
  historical receipt. The caller must independently prove ancestry from Git;
  a receipt is not proof of ancestry, authenticity, or reviewer identity.
  Changed base, force-push, unknown ancestry, engine, scope, settings, or
  incomplete coverage invalidate continuity for the whole comparison.
- Even with verified lineage, retain evidence only for exact paired files with
  identical paths, bytes, dependent bytes and evidence digest. No row-index,
  name, geometry or rename heuristics. Approximate results, new or modified
  pairs, and absent prior pairs are reported separately. No approvals are
  stored or carried.
- The receipt covers paired file evidence only. Added/deleted/unpaired files,
  exclusions, remarks and all original results remain visible in the overall
  report. If that scope cannot be accounted for, do not construct a complete
  receipt. The comparison helper never establishes geometry equivalence,
  approval, or resolution of a disappeared finding.

Receipts contain hashes and paths, not model bytes. They may still disclose
private file names and must not leave their existing repository or local
reviewer boundary. The next stages will need independently validated producer
and storage boundaries before these results affect a review screen.

The overall evidence digest binds the full normalized report, including
unpaired/excluded items and remarks. The previous digest must match the
explicitly selected historical report; the two heads' overall digests are not
expected to match. Canonical evidence uses JSON key ordering and rejects
non-finite numbers and negative zero rather than conflating numeric values.
