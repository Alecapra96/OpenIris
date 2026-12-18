# MICARA

Personal Gaussian-splat scan supplied by Alejandro for the hologram demo. The original PLY contains 249,318 Gaussians. The full OpenAvatar file preserves all of them; the smaller files retain 160,000 and 60,000 Gaussians respectively for mobile rendering. The conversion reorients the scan upright and retains the spherical harmonics through degree 2, as supported by the viewer.

The model is a static scan without facial animation controls. The source PLY is retained by its author. The converted files can be regenerated using `scripts/convert-micara.py` and NumPy.
