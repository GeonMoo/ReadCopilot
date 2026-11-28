# Native PDF Compatibility Decision

Status: completed for G001 compatibility decision
Date: 2026-08-11
Source plan: `.omx/plans/obsidian-pdf-contextual-annotation-agent-v1-plan.md`

## Decision Summary

Shipped v1 baseline: plugin-owned PDF surface.

Native enablement: BLOCK.

Owned-surface progression: CLEAR.

The native Obsidian PDF viewer path is not approved for v1 because the required public compatibility evidence is incomplete. The plugin-owned PDF surface remains the release baseline because it gives the plugin direct control over selection, overlays, coordinates, and teardown without depending on undocumented PDF viewer internals.

## Named Checks

### 1. Documented API Path

Result: PASS.

Public Obsidian typings cover the plugin lifecycle, workspace, vault, settings, and `SecretStorage` APIs needed for the non-PDF portions of the plugin shell and local-first storage flow.

Evidence basis:
- Public Obsidian typings expose the documented plugin, workspace, vault, settings, and secret-storage surface.

### 2. Native PDF View Extension Safety

Result: FAIL/DEFER.

No public `PdfView` contract was identified that allows the plugin to observe or extend the native PDF view without relying on unstable internals for selection, page geometry, or overlay mounting.

Impact:
- Native viewer integration cannot be treated as supported behavior.
- Any native adapter remains compatibility code only and must stay behind `PdfSurfaceAdapter`.

### 3. Coordinate Round-Trip Stability

Result: FAIL/DEFER.

No runtime evidence exists showing native PDF selection and coordinate round-trips remain stable across at least one zoom change and one rotation change.

Impact:
- Native coordinates cannot be trusted as the canonical persistence contract.
- The canonical coordinate contract must be owned by the plugin surface until native evidence proves parity.

### 4. Deferred View Compatibility

Result: PASS.

The public deferred-views guidance supports safe view loading patterns using `revealLeaf()` or `loadIfDeferred()` where needed.

Evidence basis:
- Obsidian deferred-view documentation provides the supported loading boundary for workspace view access.

### 5. Clean Teardown

Result: FAIL/DEFER.

No public native PDF runtime or teardown evidence exists proving the adapter can remove overlays and listeners without orphaned DOM or leaked handlers.

Impact:
- Native adapter lifecycle safety is unproven.
- Native enablement remains blocked until teardown evidence is gathered against a real runtime target.

## Downstream Prohibitions

- No later phase may assume native Obsidian PDF viewer support unless this artifact, or a successor compatibility artifact, explicitly marks all five named checks green.
- No implementation may depend directly on private native PDF viewer DOM, PDF.js instances, page geometry, overlay containers, or event listeners outside `PdfSurfaceAdapter`.
- No annotation persistence, coordinate normalization, queue behavior, margin rendering, notes navigation, or re-analysis logic may require the native viewer path.
- Native support must remain disabled by default until checks 2, 3, and 5 are converted from `FAIL/DEFER` to `PASS` with concrete runtime evidence.
- The plugin-owned PDF surface is the only approved shipped baseline for v1.

## Exit Criteria Assessment

The artifact names the chosen baseline path, records the exact pass/fail/defer result for each Phase 0 check, and explains why native PDF support is blocked. This satisfies the Phase 0 compatibility decision exit criteria while allowing owned-surface implementation to proceed.
