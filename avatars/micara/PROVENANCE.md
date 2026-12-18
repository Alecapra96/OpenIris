# Alejandro

Personal Gaussian-splat scan supplied by Alejandro for the hologram demo. The original PLY contains 249,318 Gaussians. The full OpenAvatar file preserves all of them; the smaller files retain 160,000 and 60,000 Gaussians respectively for mobile rendering. The conversion reorients the scan upright and retains the spherical harmonics through degree 2, as supported by the viewer.

Seven hand-authored speech controls move the lips and jaw. A recessed surface adds 277 splats inside the mouth. The source PLY is retained by its author. The converted files can be regenerated using `scripts/convert-micara.py` and NumPy.
