// 动态半色调点阵背景：固定网格圆点，浓度只控制点的大小（永不连成实心）
(() => {
  const canvas = document.getElementById('bg');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const gap = 7;          // 网格间距（CSS px）
  const maxR = 2.4;       // 最大点半径，小于 gap/2，保证点之间有空隙
  const home = { x: 0.8, y: 0.22 };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let W = 0, H = 0, dpr = 1, ink = [20, 23, 31], accent = [15, 143, 131], dark = false;
  let mx = home.x, my = home.y, tx = home.x, ty = home.y;
  let last = 0, raf = 0, idleTimer = 0;
  const ripples = [];

  const parse = (value) => {
    const hex = value.trim().replace('#', '');
    return /^[0-9a-f]{6}$/i.test(hex) ? [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null;
  };

  function readColors() {
    const style = getComputedStyle(document.documentElement);
    ink = parse(style.getPropertyValue('--ink')) || ink;
    accent = parse(style.getPropertyValue('--primary')) || accent;
    dark = (ink[0] + ink[1] + ink[2]) / 3 > 128;
  }

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function titleBox() {
    const el = document.querySelector('.intro-copy');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, rx: r.width / 2 + 30, ry: r.height / 2 + 24 };
  }

  // 4 档颜色：k=0 外圈淡色 → k=1 品牌色
  function bucketStyle(b) {
    const k = b / 3;
    const c = ink.map((v, i) => Math.round(v + (accent[i] - v) * k));
    const a = dark ? 0.16 + k * 0.6 : 0.22 + k * 0.6;
    return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  }

  function draw(time) {
    const t = time / 1000;
    mx += (tx - mx) * 0.12;
    my += (ty - my) * 0.12;
    const cx = mx * W, cy = my * H;
    const R = Math.min(W, H) * 0.42;     // 影响半径
    const box = titleBox();
    for (let i = ripples.length - 1; i >= 0; i--) if (t - ripples[i].t > 1.4) ripples.splice(i, 1);
    const paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    for (let y = gap / 2; y < H; y += gap) {
      for (let x = gap / 2; x < W; x += gap) {
        const d = Math.hypot(x - cx, y - cy) / R;
        let v = Math.exp(-d * d * 2.2) * (0.85 + 0.15 * Math.sin(d * 9 - t * 2));
        for (const r of ripples) {
          const age = t - r.t;
          const rd = Math.hypot(x - r.x, y - r.y);
          v += 0.6 * Math.exp(-((rd - age * 520) ** 2) / 1800) * (1 - age / 1.4);
        }
        if (box) {
          const bx = (x - box.cx) / box.rx, by = (y - box.cy) / box.ry;
          v *= 1 - 0.9 * Math.exp(-(bx * bx + by * by) * 1.5);
        }
        if (v < 0.06) continue;
        v = Math.min(1, v);
        const r = 0.45 + v * (maxR - 0.45);
        const b = Math.min(3, Math.floor(v * 3.6));
        paths[b].moveTo(x + r, y);
        paths[b].arc(x, y, r, 0, Math.PI * 2);
      }
    }
    ctx.clearRect(0, 0, W, H);
    for (let b = 0; b < 4; b++) { ctx.fillStyle = bucketStyle(b); ctx.fill(paths[b]); }
  }

  function loop(time) {
    raf = requestAnimationFrame(loop);
    if (time - last < 30) return;
    last = time;
    draw(time);
  }

  function start() {
    cancelAnimationFrame(raf);
    if (reduce.matches) draw(0); else raf = requestAnimationFrame(loop);
  }

  function goHome() { tx = home.x; ty = home.y; }

  addEventListener('pointermove', (e) => {
    tx = e.clientX / W; ty = e.clientY / H;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(goHome, 4000);
  }, { passive: true });
  addEventListener('pointerdown', (e) => {
    ripples.push({ x: e.clientX, y: e.clientY, t: performance.now() / 1000 });
    if (ripples.length > 4) ripples.shift();
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', goHome);
  addEventListener('resize', () => { resize(); if (reduce.matches) draw(0); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAnimationFrame(raf); else start(); });
  reduce.addEventListener('change', start);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readColors);
  new MutationObserver(() => { readColors(); if (reduce.matches) draw(0); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  readColors();
  resize();
  start();
})();
