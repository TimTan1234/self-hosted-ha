# #0064 Inputs for re-baking the private rooms exist only in ~/.cache/self-hosted-ha-v2-look; clearing that cache makes a re-bake impossible

- 2026-12-25T00:36:32Z `issue`: Inputs for re-baking the private rooms exist only in ~/.cache/self-hosted-ha-v2-look; clearing that cache makes a re-bake impossible [.dev-ha/rooms/source/gaming/kit.mjs:14]
- 2026-12-25T01:26:45Z `fix`: All bake inputs now live in .dev-ha/rooms/source/models; four rooms re-baked without ~/.cache were byte-identical. Second copy in /mnt/data/self-hosted-ha-private (112 files, hashes equal). [.dev-ha/rooms/source/README.md]
