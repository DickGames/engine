# Camera wall sections

Author each removable wall span as an upper mesh and a closed permanent base.
Use tools/wall_sections.py split_span on solid intervals only. Leave openings
empty and keep movement colliders independent. Group mounted details with
their support. Mark roof and ceiling separately. Never include walkable floors
in a building's low-wall range.

Parts::architecture maps triangles to stable one-based section IDs after batching.
Pass oriented boxes [x,y,z,width,height,depth,yaw] in metres and radians.
Permanent boxes take priority at shared seams. Preserve these IDs in every LOD.

Use CameraCollision::section_arm_with with WallMode (Auto by default, Full,
Low). Pass its 12 IDs and the local range from wall_building to WallSelection::new.
Upload uniform() as four vec4 rows and use wall_hidden from SECTION_WGSL in
each camera-visible pass. Use hides() for visual picking, never for physics.
Clear the selection for first person. Persist the mode in the host preferences.

Auto checks overhead and sweeps a 0.54 m radius toward the requested eye.
Low adds the active building range. Full deliberately preserves occluders.
Unmarked solids can still obstruct sight at the comfort limit. The returned
boolean reports this conflict so the host can offer a different view.
