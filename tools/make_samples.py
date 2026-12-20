"""Generate synthetic sample panels for FigureLab (no external data needed)."""
import os

import numpy as np
from PIL import Image

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "samples")
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(4)


def viridis(v):
    """Tiny viridis approximation (5 stops, linear interpolation)."""
    stops = np.array([
        [0.267, 0.005, 0.330],
        [0.229, 0.322, 0.545],
        [0.127, 0.567, 0.551],
        [0.369, 0.789, 0.383],
        [0.993, 0.906, 0.144],
    ])
    v = np.clip(v, 0, 1)
    x = v * (len(stops) - 1)
    i = np.clip(np.floor(x).astype(int), 0, len(stops) - 2)
    f = (x - i)[..., None]
    return stops[i] * (1 - f) + stops[i + 1] * f


def afm():
    h, w = 900, 1200
    yy, xx = np.mgrid[0:h, 0:w]
    z = 0.35 * np.sin(xx / 90) * np.cos(yy / 120)
    for _ in range(26):  # terraces
        cx, cy = rng.uniform(0, w), rng.uniform(0, h)
        s = rng.uniform(40, 160)
        z += rng.uniform(-0.5, 0.5) * np.exp(-(((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * s * s)))
    scratch = np.exp(-((yy - (0.45 * h + 0.28 * (xx - 0.3 * w))) ** 2) / (2 * 14 ** 2))
    z -= 0.45 * scratch
    z += rng.normal(0, 0.035, (h, w))
    z = (z - z.min()) / (z.max() - z.min())
    rgb = (viridis(z) * 255).astype("uint8")
    Image.fromarray(rgb).save(os.path.join(OUT, "afm_height.png"), dpi=(300, 300))
    print("afm_height.png", rgb.shape)


def fluorescence():
    h, w = 1024, 1280
    yy, xx = np.mgrid[0:h, 0:w]
    img = np.zeros((h, w), np.float32)
    for _ in range(18):
        cx, cy = rng.uniform(0.05, 0.95) * w, rng.uniform(0.05, 0.95) * h
        a, b = rng.uniform(38, 78), rng.uniform(38, 78)
        th = rng.uniform(0, np.pi)
        xr = (xx - cx) * np.cos(th) + (yy - cy) * np.sin(th)
        yr = -(xx - cx) * np.sin(th) + (yy - cy) * np.cos(th)
        img += rng.uniform(0.5, 1.0) * np.exp(-(xr ** 2 / (2 * a * a) + yr ** 2 / (2 * b * b)))
        img += 0.55 * np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * 16 ** 2))  # nucleus
    img = img / img.max()
    img = np.clip(img + rng.normal(0, 0.02, img.shape), 0, 1)
    rgb = np.zeros((h, w, 3), np.uint8)
    rgb[..., 1] = (img ** 0.85 * 245).astype(np.uint8)
    rgb[..., 0] = (img ** 2.2 * 60).astype(np.uint8)
    rgb[..., 2] = (img ** 3 * 90).astype(np.uint8)
    Image.fromarray(rgb).save(os.path.join(OUT, "fluorescence.png"), dpi=(300, 300))
    arr16 = (img * 65535).astype(np.uint16)
    Image.fromarray(arr16, mode="I;16").save(os.path.join(OUT, "fluorescence_16bit.tif"), dpi=(300, 300))
    print("fluorescence.png + 16-bit tif", rgb.shape)


def plot():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(4, 3), dpi=300)
    x = np.linspace(0, 10, 40)
    for k, c in enumerate(["#1f77b4", "#d62728", "#2ca02c"]):
        y = np.sin(x + k) * np.exp(-x / 12) + 0.05 * rng.normal(size=x.size)
        ax.plot(x, y, "o-", ms=3.2, lw=1.1, color=c, label=f"sample {k+1}")
    ax.set_xlabel("time (s)")
    ax.set_ylabel("response (a.u.)")
    ax.legend(frameon=False, fontsize=7)
    ax.spines[["top", "right"]].set_visible(False)
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "spectrum_panel.png"), dpi=300)
    plt.close(fig)
    print("spectrum_panel.png")


afm()
fluorescence()
plot()
