# Quote Anchors with Outdated State for Annotations

Annotations attach to rendered Markdown content, and that content gets edited — both in this app and, more often, externally in whatever editor the user prefers. Anchoring annotations to positions (line or block numbers) would silently misplace them after every edit. We decided to anchor annotations to content and make anchor failure explicit.

**Decision:**
- An Anchor stores content references, never positions: a text-range anchor stores the selected text per block plus short surrounding-context excerpts; a whole-block anchor stores the block text plus its heading path. Cross-block selections become one annotation with per-block segments.
- Anchors are re-located by fuzzy matching whenever the document content changes (load, and after in-app saves). A failed match marks the annotation **Outdated**: still listed with a badge and a snapshot of the anchored text, never silently repositioned or dropped.
- Outdated annotations can be manually re-anchored by re-selecting the target content, reusing the same selection→anchor pipeline as creation.

**Considered Options:**
- Line/block-number positions — rejected: silent mispositioning after edits; the failure mode is invisible wrongness.
- Editor-coupled anchor maintenance (update anchors live while editing in Edit Mode) — rejected: only covers in-app edits; a previewer's documents are mostly edited elsewhere.
- Exact-match-only quotes — rejected: whitespace and formatting tweaks would orphan annotations far too easily.

**Consequences:**
- Fuzzy-match quality defines the felt reliability of the whole feature; the matcher is the seam to test hardest.
- The Source-view echo derives source lines by locating the quote in the raw Markdown — best-effort, degrading to the Outdated badge rather than to a wrong line.
- Anchor payloads (quotes, context, heading paths) are committed to the storage format on day one; changing the anchor model later means a data migration.

## Addendum (2026-11-30)

An Outdated Annotation is never given an estimated position. That route was investigated across #40–#49 and closed; it is re-anchored by whoever changed the document — the reader selects the new text in the Preview, or an agent quotes it through the omk CLI. The CLI answers the Outdated question by approximation on its own block model; the Preview remains the surface that decides.

## Addendum (2026-11-30): Block Witness

The resolver accepted the highest-scoring quote occurrence by relative score alone, so when an annotated block was deleted or its quote rewritten, the same text surviving in an unrelated block could re-anchor there. The Annotation went Active again on text it was never attached to, with no badge — against this ADR's promise. #50 fixes that with a block witness evaluated only for the occurrence scoring already chose; selection, scoring and weights are unchanged, and whole-block segments are untouched.

**Decision:** a text Anchor resolves only in a block that is unchanged, or still recognisably the stored block:

- token overlap with the stored block text is at least 0.6 (the smaller of the two directional multiset shares); or
- the block merely grew or shrank around the quote: one text contains the other, or nearly does (the larger directional share is at least 0.95), the block type is unchanged, and at least 24 characters of stored context survive beside the quote.

An exact block is always accepted. After the witness passes, two or more near-identical blocks (token overlap at least 0.8) that are not exact make the Anchor ambiguous and it becomes Outdated — the previous "two identical blocks are ambiguous" rule extended to near-copies. An unsupported occurrence makes the whole Anchor Outdated through the existing resolution paths: no new state, no UI change, no storage change.

**Accepted behaviour changes:**
- A paragraph that lost 40% or more of its words is Outdated even when the quote and the surrounding context survive.
- A sentence moved into another paragraph is Outdated instead of following the text.

**Measured effect** (2,824 synthetic Anchors over 12 repository documents):
- Wrong re-anchors after the quote left its block: 1503 → 23 of 18,833.
- Silent jumps after an in-block edit: 86 → 5 of 18,500.
- Annotations that were Active and become Outdated: 196 of 18,500 (1.1%).
- A 12-character context floor, evaluated as the alternative, leaves 106 and 51 wrong and turns 2,010 (10.9%) of benign edits Outdated.

See #50.
