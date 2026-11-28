# Quran Werd

A daily Qur'an revision (murajah) tracker. Users record the ranges they've
memorized, then follow a recurring daily schedule that cycles through those
ranges indefinitely so nothing is forgotten.

## Language

**Range**:
A contiguous span of ayat within a single surah that a user has memorized.
Identified by a stable, content-derived `rangeId` (`surah:from:to`) so it
survives independently of any schedule built from it.
_Avoid_: Memorization, section

**Werd**:
A chunk of a Range sized to fit `dailyCapacity`, generated on demand as part
of a RevisionPlan's cycle. A Werd has no identity of its own beyond the
current cycle — it's recomputed whenever the plan regenerates, and nothing
outside the RevisionPlan should hold a durable reference to one.
_Avoid_: Portion, chunk (as a standalone term), daily task

**Cycle**:
One full pass through all of a user's memorized Ranges, chunked into an
ordered sequence of Werds. A cycle ends when every Werd in it has been
completed; the next cycle only starts when the user explicitly regenerates
the plan (no automatic recycling).
_Avoid_: Round, pass

**RevisionPlan**:
The single source of truth for a user's schedule and progress: `dailyCapacity`,
`revisionDays`, the ordered `incompleteAwrad` (Werds not yet done this cycle) and
`completedAwrad` (Werds done this cycle, each with a `completedAt`). There is
no separate log of completions — the Current Werd and Next Werd are derived
entirely from these two lists.
_Avoid_: Schedule, revision log

**revisionDays**:
The weekdays (JS `getDay()` numbering: 0 = Sunday ... 6 = Saturday) on which
the user revises. They only say *which days* the user revises; they never
change how many pages a Werd holds — `dailyCapacity` is pages per revision
day (2 pages + 3 days = 2 pages on each of those 3 days). Plans created
before this field existed behave as all 7 days. The server does not decide
whether "today" is a revision day (it has no user timezone): the client
compares its local weekday with `revisionDays`.
_Avoid_: Schedule days, active days

**dailyCapacity**:
The number of Mushaf pages that make up one Werd (a positive integer: 1, 2,
3, ...). Not an ayah count. A Werd's boundaries always land on Mushaf page
boundaries (via `AYAH_MAP`/`PAGE_MAP`), except when truncated by the end of
the Range it's drawn from.
_Avoid_: Pace, speed

**Current Werd**:
The Werd the user is meant to act on right now. It's the last item of
`completedAwrad` if that Werd's `completedAt` falls on today's date
(meaning today's Werd is already done and is still "current" until the next
one is claimed); otherwise it's the first item of `incompleteAwrad`. There
is none once the plan is Finished and the last completion wasn't today.
_Avoid_: Today's Werd, Today Werd — "current" is a queue position, not a
calendar day, even though today's date is one of the two inputs to deriving it

**Next Werd**:
The Werd that becomes current once the present Current Werd is claimed.
If the Current Werd came from `completedAwrad` (today's is already done),
the Next Werd is the first item of `incompleteAwrad`; if the Current Werd
came from `incompleteAwrad`, the Next Werd is the second item of
`incompleteAwrad`. May be none.
_Avoid_: Upcoming Werd, Following Werd

**Finished** (plan status):
The state once `incompleteAwrad` is empty — the user has completed every
Werd in the current cycle. This is independent of when the last Werd was
completed: a plan finished yesterday is still Finished today, it doesn't
revert to Active. The plan stays `finished` until the user explicitly
regenerates it; nothing happens automatically.
_Avoid_: Completed (that's the status of an individual Werd, not the plan)

**Resync**:
The operation that keeps `incompleteAwrad` consistent with the user's
Ranges whenever they change outside of a full plan Regenerate. A Resync
never touches `completedAwrad` — it only recomputes `incompleteAwrad` from
current Ranges minus `completedAwrad`, then reassigns `order` from 1. A
Werd's `order` is therefore a queue position within `incompleteAwrad`, not
a durable identifier, and can momentarily coincide with an unrelated
`order` value sitting in `completedAwrad`.
_Avoid_: Regenerate — reserved for the full-plan reset (Generate /
Update Capacity) that also wipes `completedAwrad`; a Resync never does that

## Plan Resync

Any change to a user's Ranges — adding or deleting — must keep
`incompleteAwrad` in sync with the new memorization state. Both directions
follow one rule:

1. **Gate on `changed`.** The Range write (add or delete) reports whether
   it actually altered total ayah coverage, not just whether a merge/split
   happened structurally. A Resync only runs if `changed` is true —
   resubmitting already-covered ayahs, or deleting ayahs that were never
   stored, is a no-op.
2. **Gate on relevance to the plan** (delete only). A deletion additionally
   checks whether the removed span overlaps something still in
   `incompleteAwrad`; if it only touched already-completed ayahs (or
   nothing at all), the plan is left untouched. Adding has no equivalent
   check — newly memorized ayahs can never already be represented in the
   plan, so `changed` alone is sufficient to trigger a Resync.
3. **Rebuild `incompleteAwrad` from scratch.** Pull the fresh, full set of
   Ranges, subtract everything already in `completedAwrad` (per-surah
   interval subtraction against `completedAwrad`'s own stored boundaries —
   this is what still recovers a gap like `21-29` even after the
   Memorization store has merged `1-20`, `21-29`, and `30-40` into one
   stored Range `1-40`; the subtraction doesn't care how storage merged
   things), then re-chunk into Werds and replace `incompleteAwrad`
   wholesale.
4. **No plan, no-op.** If the user has never called Generate, there is no
   RevisionPlan to resync — the Range write still succeeds, but no plan is
   touched or created.
