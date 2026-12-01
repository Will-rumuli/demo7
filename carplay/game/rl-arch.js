/* ============================================================
 * game.rl-arch.js —— 程序化写实建筑（全新设计，零外部资源）
 *   一套贴图 = 8m × 6.4m（两层楼），按“真实构造”逐像素画：
 *     玻璃幕墙   竖梃 / 横梁 / 层间防火板 / 室内遮阳帘 / 云影反射
 *     抹灰墙     拉毛灰泥 + 窗洞（窗框、外挑窗台、雨痕）
 *     清水砖     错缝砖 + 砖色随机 + 石质窗楣窗台
 *     压型钢板   竖向波纹肋 + 板缝 + 螺栓线 + 底部溅泥
 *     清水混凝土 模板缝 / 对拉螺栓孔 / 水渍 / 骨料
 *     底层商铺   石材基座 / 通高橱窗 / 店内暖光 / 店招带
 *   几何不是方块堆叠：倒角八边形平面 → 逐层挤出 → 分段退台，
 *   层间挑板、檐口、女儿墙、竖向翅片、住宅阳台、底层柱廊+雨棚、
 *   屋顶楼梯间/空调机组/水箱/天线、仓库双坡屋面+卷帘门+装卸雨棚。
 *   顶点色做逐楼色彩 + 自下而上 AO；所有构件按立面 UV 展开（u 沿墙米数、v 世界高度）。
 * ============================================================ */
(function () {
'use strict';
var WIN = GameGlobal, THREE = WIN.THREE, G = WIN.G, TAU = Math.PI * 2;
var RL = G.RL, A = RL.A = {};
var TW = 8, TH = 6.4;                       // 一张贴图覆盖的世界尺寸（米）
var CL = RL.CL;

/* ---------- 小工具 ---------- */
function nz(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function sstep(a, b, x) { x = nz((x - a) / (b - a)); return x * x * (3 - 2 * x); }
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function mulc(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

/* ============================================================
 * 一、贴图
 * ============================================================ */
function tGlass(X, Y, o) {
  var FH = 3.2, CW = 2.0;
  var fl = Math.floor(Y / FH), yy = Y - fl * FH;
  var cl = Math.floor(X / CW), xx = X - cl * CW;
  var hp = G.pHash(cl, fl, 7);
  if (yy < 0.44) {                                    // 层间防火板（拉丝铝）
    var br = 0.86 + 0.14 * Math.sin(Y * 90.0);
    var n0 = G.pFbm(X / TW, Y / TH, 8, 2, 3);
    var k0 = br * (0.88 + 0.24 * n0);
    o.r = 0.196 * k0; o.g = 0.212 * k0; o.b = 0.232 * k0;
    o.h = 0.42; o.ro = 0.34; o.me = 0.72; return;
  }
  if (xx < 0.075 || xx > CW - 0.075 || (yy > 2.56 && yy < 2.64)) {   // 竖梃 / 横梁
    var n1 = G.pNoise(X * 5, Y * 5, 40, 40, 4);
    var k1 = 0.92 + 0.2 * n1;
    o.r = 0.105 * k1; o.g = 0.112 * k1; o.b = 0.120 * k1;
    o.h = 0.64; o.ro = 0.40; o.me = 0.68; return;
  }
  var t = (yy - 0.44) / 2.12;
  var refl = 0.135 + 0.26 * sstep(0, 1, t) + 0.045 * Math.sin(t * 3.2 + cl * 0.9);
  var cloud = G.pFbm(X / TW * 1.6 + cl * 0.11, t * 0.7 + fl * 0.2, 4, 3, 9);
  refl += 0.10 * Math.max(0, cloud - 0.44);
  var c = [0.075 + refl * 0.80, 0.096 + refl, 0.118 + refl * 1.10];
  if (hp < 0.17) {                                    // 室内遮阳帘
    var bl = 0.5 + 0.5 * Math.sin(yy * 68.0 + X * 0.18);
    c = mix(c, [0.30, 0.286, 0.262], 0.60 * (0.86 + 0.14 * bl));
  } else if (hp > 0.90) {                             // 展示厅灯带
    var gl = 0.55 + 0.45 * Math.sin((xx * 0.5 + t * 2.2) * 2.0 + hp * 7.0);
    c = mix(c, [0.30, 0.246, 0.166], 0.26 + 0.20 * gl);
  } else if (hp > 0.82) c = mix(c, [0.155, 0.158, 0.155], 0.42);   // 拉帘
  var edge = Math.min(xx - 0.075, CW - 0.075 - xx, yy - 0.44, FH - 0.02 - yy);
  c = mulc(c, 0.84 + 0.16 * sstep(0, 0.13, edge));
  var dirtd = 1 - 0.05 * Math.max(0, G.pNoise(X * 1.3, Y * 0.25, 80, 9, 12) - 0.55) * 2.2;
  o.r = c[0] * dirtd; o.g = c[1] * dirtd; o.b = c[2] * dirtd;
  o.h = 0.26 + 0.03 * hp; o.ro = 0.042 + 0.05 * hp; o.me = 0.86;
}
// 通用窗洞（4 扇 / 层）；返回 [dx, yy]
function win4(X, Y) { return [Math.abs(X - (Math.floor(X / 2) + 0.5) * 2), Y - Math.floor(Y / 3.2) * 3.2]; }
function glassPix(ci, dx, hw, yy, ys, wh, hp) {
  var t = (yy - ys) / wh;
  var sky = 0.19 + 0.22 * sstep(0, 1, t);
  var c = [0.085 + sky * 0.80, 0.105 + sky * 0.94, 0.125 + sky * 1.06];
  if (hp < 0.30) c = mix(c, [0.50, 0.475, 0.425], 0.50);          // 窗帘
  else if (hp > 0.87) c = mix(c, [0.28, 0.222, 0.152], 0.34);     // 室内灯
  var edge = Math.min(hw - dx, yy - ys, ys + wh - yy);
  return mulc(c, 0.80 + 0.20 * sstep(0, 0.11, edge));
}
function tPlaster(X, Y, o) {
  var u = X / TW, v = Y / TH;
  var n = G.pFbm(u * 2, v * 2, 10, 4, 11), f = G.pNoise(u * 90, v * 90, 90, 90, 5);
  var k = 0.92 + 0.13 * n + 0.026 * f;
  var sr = G.pNoise(u * 26, v * 2.2, 26, 3, 17);
  k *= 1 - 0.09 * Math.max(0, sr - 0.55);
  var d0 = G.pFbm(u * 0.7, v * 0.7, 4, 3, 19);
  k *= 0.94 + 0.12 * d0;
  var c = [0.575 * k, 0.548 * k, 0.508 * k];
  var w = win4(X, Y), dx = w[0], yy = w[1];
  var hw = 0.66, ys = 0.95, wh = 1.66, fl = Math.floor(Y / 3.2);
  if (dx < hw && yy > ys && yy < ys + wh) {
    var ci = glassPix(c, dx, hw, yy, ys, wh, G.pHash(Math.floor(X / 2), fl, 13));
    o.r = ci[0]; o.g = ci[1]; o.b = ci[2]; o.h = 0.30; o.ro = 0.11; o.me = 0.5; return;
  }
  if (dx < hw + 0.075 && yy > ys - 0.075 && yy < ys + wh + 0.075) {
    var q = 0.70 + 0.03 * n;
    o.r = q; o.g = q * 0.985; o.b = q * 0.955; o.h = 0.66; o.ro = 0.5; o.me = 0.08; return;
  }
  if (dx < hw + 0.10 && yy > ys - 0.14 && yy <= ys) {
    var s = 0.72 + 0.03 * n;
    o.r = s; o.g = s * 0.98; o.b = s * 0.94; o.h = 0.80; o.ro = 0.62; o.me = 0.04; return;
  }
  o.r = c[0]; o.g = c[1]; o.b = c[2];
  o.h = 0.36 + 0.10 * n + 0.035 * f; o.ro = 0.83 - 0.05 * n; o.me = 0.02;
}
function tBrick(X, Y, o) {
  var bw = TW / 32, bh = TH / 80;
  var row = Math.floor(Y / bh), ly = Y - row * bh;
  var shift = (row & 1) ? bw * 0.5 : 0;
  var col = Math.floor((X + shift) / bw), lx = X + shift - col * bw;
  var hb = G.pHash(col, row, 21);
  var inside = lx > 0.006 && lx < bw - 0.006 && ly > 0.005 && ly < bh - 0.005;
  var base = mix([0.300, 0.152, 0.112], [0.455, 0.242, 0.172], hb);
  base = mix(base, [0.262, 0.195, 0.170], G.pHash(col, row, 22) * 0.45);
  var w = win4(X, Y), dx = w[0], yy = w[1];
  var hw = 0.62, ys = 1.02, wh = 1.62, fl = Math.floor(Y / 3.2);
  if (dx < hw && yy > ys && yy < ys + wh) {
    var ci = glassPix(base, dx, hw, yy, ys, wh, G.pHash(Math.floor(X / 2), fl, 31) * 0.94);
    o.r = ci[0]; o.g = ci[1]; o.b = ci[2]; o.h = 0.30; o.ro = 0.11; o.me = 0.5; return;
  }
  if (dx < hw + 0.085 && yy > ys - 0.085 && yy < ys + wh + 0.085) {
    var q = 0.66 + 0.03 * hb;
    o.r = q; o.g = q * 0.985; o.b = q * 0.96; o.h = 0.70; o.ro = 0.55; o.me = 0.06; return;
  }
  if (dx < hw + 0.15 && yy > ys - 0.30 && yy <= ys - 0.085) {       // 石窗台
    var s = 0.70 + 0.03 * hb;
    o.r = s; o.g = s * 0.98; o.b = s * 0.945; o.h = 0.85; o.ro = 0.6; o.me = 0.04; return;
  }
  if (dx < hw + 0.16 && yy > ys + wh + 0.085 && yy < ys + wh + 0.28) {  // 石窗楣
    var l = 0.66 + 0.03 * hb;
    o.r = l; o.g = l * 0.98; o.b = l * 0.95; o.h = 0.76; o.ro = 0.6; o.me = 0.04; return;
  }
  if (inside) {
    var k = 0.94 + 0.12 * hb;
    o.r = base[0] * k; o.g = base[1] * k; o.b = base[2] * k;
    o.h = 0.62 + 0.14 * hb; o.ro = 0.86; o.me = 0.03; return;
  }
  var m = 0.49 + 0.06 * G.pNoise(X * 60, Y * 60, 60, 60, 3);
  o.r = m * 0.98; o.g = m * 0.955; o.b = m * 0.91; o.h = 0.34; o.ro = 0.9; o.me = 0.02;
}
function tMetal(X, Y, o) {
  var pitch = TW / 27, rx = (X % pitch) / pitch;
  var rib = Math.cos(rx * TAU);
  var k = 0.84 + 0.15 * rib;
  var seam = Math.min(X % 1.0, 1.0 - (X % 1.0));
  k *= 0.945 + 0.055 * sstep(0, 0.022, seam);
  var n = G.pFbm(X / TW, Y / TH, 4, 3, 31);
  var sr = G.pNoise(X * 0.9, Y * 0.10, 9, 2, 33);
  k *= 1 - 0.10 * Math.max(0, sr - 0.55);
  var fl = Math.floor(Y / 3.2), yy = Y - fl * 3.2;
  if (yy < 0.05) {                                     // 板端压条
    o.r = 0.30; o.g = 0.31; o.b = 0.32; o.h = 0.08; o.ro = 0.6; o.me = 0.7; return;
  }
  var bolt = Math.abs(yy - 0.42) < 0.016 ? 0.93 : 1;
  var c = [0.592 * k * bolt, 0.608 * k * bolt, 0.622 * k * bolt];
  var mud = sstep(1.4, 0.1, Y) * 0.22;
  c = mix(c, [0.30, 0.258, 0.208], mud);
  o.r = c[0]; o.g = c[1]; o.b = c[2];
  o.h = 0.44 + 0.32 * rib; o.ro = 0.36 + 0.10 * n; o.me = 0.88;
}
function tConcrete(X, Y, o) {
  var u = X / TW, v = Y / TH;
  var fy = Y % 0.6;
  var n = G.pFbm(u * 1.4, v * 1.1, 6, 4, 41), f = G.pNoise(u * 120, v * 120, 120, 120, 7);
  var k = 0.585 + 0.10 * n + 0.028 * f;
  var c = [k, k * 0.992, k * 0.968];
  var stain = G.pNoise(u * 18, v * 1.6, 18, 2, 43);
  c = mulc(c, 1 - 0.13 * Math.max(0, stain - 0.5));
  var h = 0.44 + 0.06 * f;
  if (fy < 0.014) { c = mulc(c, 0.74); h = 0.18; }
  var tie = Math.abs((X % 1.2) - 0.6) < 0.045 && Math.abs((Y % 0.6) - 0.31) < 0.04;
  if (tie) { c = mulc(c, 0.62); h = 0.24; }
  var w = win4(X, Y), dx = w[0], yy = w[1];
  var hw = 0.58, ys = 1.02, wh = 1.42, fl = Math.floor(Y / 3.2);
  if (dx < hw && yy > ys && yy < ys + wh) {
    var ci = glassPix(c, dx, hw, yy, ys, wh, G.pHash(Math.floor(X / 2), fl, 47));
    o.r = ci[0]; o.g = ci[1]; o.b = ci[2]; o.h = 0.28; o.ro = 0.10; o.me = 0.5; return;
  }
  if (dx < hw + 0.07 && yy > ys - 0.07 && yy < ys + wh + 0.07) {
    o.r = 0.20; o.g = 0.205; o.b = 0.21; o.h = 0.68; o.ro = 0.42; o.me = 0.55; return;
  }
  o.r = c[0]; o.g = c[1]; o.b = c[2]; o.h = h; o.ro = 0.88; o.me = 0.03;
}
function tShop(X, Y, o) {
  if (Y < 0.55) {                                       // 花岗岩基座（抛光）
    var n = G.pNoise(X * 4, Y * 9, 4, 9, 51);
    var k = 0.145 + 0.075 * n;
    o.r = k; o.g = k * 1.02; o.b = k * 1.06; o.h = 0.5 + 0.1 * n; o.ro = 0.24; o.me = 0.18; return;
  }
  if (Y < 4.55) {                                       // 通高橱窗
    var mod = TW / 3, mx = X % mod, mull = mx < 0.07 || mx > mod - 0.07;
    var trans = Y > 3.28 && Y < 3.35;
    if (mull || trans) {
      o.r = 0.098; o.g = 0.10; o.b = 0.105; o.h = 0.75; o.ro = 0.40; o.me = 0.62; return;
    }
    var t = (Y - 0.55) / 4.0;
    var refl = 0.20 + 0.17 * t;
    var c = [0.115 + refl * 0.82, 0.132 + refl, 0.148 + refl * 1.12];
    var id = Math.floor(X / mod), hp = G.pHash(id, 1, 55);
    if (hp < 0.62) {
      var gl = Math.exp(-Math.pow((Y - 2.5) / 1.15, 2));
      c = mix(c, [0.56, 0.46, 0.32], 0.16 + 0.52 * gl * Math.min(1, hp * 5 + 0.2));
    }
    var edge = Math.min(mx, mod - mx, Y - 0.55, 4.55 - Y);
    c = mulc(c, 0.82 + 0.18 * sstep(0, 0.10, edge));
    o.r = c[0]; o.g = c[1]; o.b = c[2]; o.h = 0.30; o.ro = 0.055; o.me = 0.72; return;
  }
  if (Y < 5.62) {                                       // 店招带
    var n2 = G.pFbm(X / TW, Y / TH * 3, 6, 3, 57);
    var k2 = 0.42 + 0.06 * n2;
    o.r = k2; o.g = k2; o.b = k2 * 1.05; o.h = 0.66; o.ro = 0.40; o.me = 0.30; return;
  }
  if (Y < 5.94) {                                       // 店招上檐（灯槽）
    var k3 = 0.62 + 0.05 * G.pNoise(X * 3, Y * 8, 30, 30, 58);
    o.r = k3; o.g = k3 * 0.99; o.b = k3 * 0.95; o.h = 0.72; o.ro = 0.55; o.me = 0.10; return;
  }
  var n4 = G.pFbm(X / TW, Y / TH, 6, 3, 59);
  var k4 = 0.63 + 0.05 * n4;
  o.r = k4; o.g = k4 * 0.98; o.b = k4 * 0.94; o.h = 0.42 + 0.05 * n4; o.ro = 0.72; o.me = 0.05;
}
var STY = {
  glass: { fn: tGlass, size: 512, k: 7 },
  plaster: { fn: tPlaster, size: 256, k: 3.2 },
  brick: { fn: tBrick, size: 256, k: 4.0 },
  metal: { fn: tMetal, size: 256, k: 5.0 },
  concrete: { fn: tConcrete, size: 256, k: 3.0 },
  shop: { fn: tShop, size: 512, k: 7 }
};
function normMap(hg, n, k) {
  var d = new Uint8Array(n * n * 4), x, y, nx, ny, il, i;
  for (y = 0; y < n; y++) for (x = 0; x < n; x++) {
    var xm = (x - 1 + n) % n, xp = (x + 1) % n, ym = (y - 1 + n) % n, yp = (y + 1) % n;
    nx = (hg[y * n + xm] - hg[y * n + xp]) * k;
    ny = (hg[ym * n + x] - hg[yp * n + x]) * k;
    il = 1 / Math.sqrt(nx * nx + ny * ny + 1);
    i = (y * n + x) * 4;
    d[i] = (nx * il * 0.5 + 0.5) * 255; d[i + 1] = (ny * il * 0.5 + 0.5) * 255;
    d[i + 2] = (il * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  return d;
}
A.tex = function (style) {
  A._t = A._t || {};
  if (A._t[style]) return A._t[style];
  var st = STY[style] || STY.concrete, n = st.size;
  var alb = new Uint8Array(n * n * 4), pk = new Uint8Array(n * n * 4), hg = new Float32Array(n * n);
  var o = { r: 0, g: 0, b: 0, h: 0, ro: 0.8, me: 0 };
  var x, y, j;
  for (y = 0; y < n; y++) for (x = 0; x < n; x++) {
    st.fn((x + 0.5) / n * TW, (y + 0.5) / n * TH, o);
    j = (y * n + x) * 4;
    alb[j] = CL(o.r * 255, 0, 255); alb[j + 1] = CL(o.g * 255, 0, 255); alb[j + 2] = CL(o.b * 255, 0, 255); alb[j + 3] = 255;
    pk[j] = 0; pk[j + 1] = CL(o.ro * 255, 0, 255); pk[j + 2] = CL(o.me * 255, 0, 255); pk[j + 3] = 255;
    hg[y * n + x] = o.h;
  }
  var res = {
    map: RL.dataTex(alb, n, n, true, true),
    normalMap: RL.dataTex(normMap(hg, n, st.k), n, n, false, true),
    pk: RL.dataTex(pk, n, n, false, true)
  };
  return (A._t[style] = res);
};
A.mats = function () {
  if (A._m) return A._m;
  var m = {};
  // 真机 WebGL1 常常没有 PMREM 环境贴图：金属度必须压低，否则幕墙/钢板会全黑
  var noEnv = !(G.renderer && G.renderer.envMap);
  var mtl = noEnv ? 0.22 : 1.0;
  Object.keys(STY).forEach(function (k) {
    var t = A.tex(k);
    var mat = new THREE.MeshStandardMaterial({
      map: t.map, normalMap: t.normalMap, roughnessMap: t.pk, metalnessMap: t.pk,
      roughness: 1, metalness: k === 'glass' ? mtl * 0.8 : mtl, vertexColors: true
    });
    mat.normalScale = new THREE.Vector2(1, 1);
    m[k] = mat;
  });
  // 阳台玻璃栏板：无贴图，靠环境反射
  m.rail = new THREE.MeshStandardMaterial({ color: 0xa8c0cc, roughness: noEnv ? 0.35 : 0.20, metalness: noEnv ? 0.16 : 0.55, vertexColors: true });
  A._m = m;
  return m;
};

/* ============================================================
 * 二、几何工具
 * ============================================================ */
function qv(S, PA, PB, PC, PD, N, cols, uvs) {
  var a = S.v(PA[0], PA[1], PA[2], N[0], N[1], N[2], uvs[0][0], uvs[0][1], cols[0][0], cols[0][1], cols[0][2], null);
  var b = S.v(PB[0], PB[1], PB[2], N[0], N[1], N[2], uvs[1][0], uvs[1][1], cols[1][0], cols[1][1], cols[1][2], null);
  var c = S.v(PC[0], PC[1], PC[2], N[0], N[1], N[2], uvs[2][0], uvs[2][1], cols[2][0], cols[2][1], cols[2][2], null);
  var d = S.v(PD[0], PD[1], PD[2], N[0], N[1], N[2], uvs[3][0], uvs[3][1], cols[3][0], cols[3][1], cols[3][2], null);
  S.ix.push(a, b, c, a, c, d);
}
// 倒角矩形（CCW，x-z 平面，y 向上）
function rectPoly(w, d, c) {
  var hw = w / 2, hd = d / 2;
  if (!c || c < 0.01) return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  return [[-hw + c, -hd], [hw - c, -hd], [hw, -hd + c], [hw, hd - c], [hw - c, hd], [-hw + c, hd], [-hw, hd - c], [-hw, -hd + c]];
}
function polyOff(P, dd) {
  var n = P.length, out = [], i;
  for (i = 0; i < n; i++) {
    var a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n];
    var e1x = b[0] - a[0], e1z = b[1] - a[1], l1 = Math.hypot(e1x, e1z) || 1;
    var e2x = c[0] - b[0], e2z = c[1] - b[1], l2 = Math.hypot(e2x, e2z) || 1;
    var n1x = e1z / l1, n1z = -e1x / l1, n2x = e2z / l2, n2z = -e2x / l2;
    var vx = n1x + n2x, vz = n1z + n2z, vl = Math.hypot(vx, vz) || 1;
    vx /= vl; vz /= vl;
    var cs = vx * n2x + vz * n2z;
    if (cs < 0.35) cs = 0.35;
    out.push([b[0] + vx * dd / cs, b[1] + vz * dd / cs]);
  }
  return out;
}
function perim(P) { var s = 0, i; for (i = 0; i < P.length; i++) { var a = P[i], b = P[(i + 1) % P.length]; s += Math.hypot(b[0] - a[0], b[1] - a[1]); } return s; }
// 贴图在 u 方向按周长取整（消除接缝，最多 2% 拉伸）
function tileU(P) { var L = perim(P), k = Math.max(1, Math.round(L / TW)); return L / k; }
function mkT(P) { return [tileU(P), TH]; }

// 立面墙带：u 沿墙连续米数、v 世界高度
function wallBand(S, P, y0, y1, T, tint, u0, ao) {
  var n = P.length, i, j, k;
  if (y1 - y0 < 0.01) return u0;
  for (i = 0; i < n; i++) {
    var a = P[i], b = P[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
    if (L < 0.05) continue;
    var N = [dz / L, 0, -dx / L];
    var nu = Math.max(1, Math.round(L / 2.9)), nv = Math.max(1, Math.round((y1 - y0) / 2.5));
    var e = RL.ih(i, 0, 3) * 0.03 - 0.015;
    for (j = 0; j < nv; j++) for (k = 0; k < nu; k++) {
      var ya = y0 + (y1 - y0) * j / nv, yb = y0 + (y1 - y0) * (j + 1) / nv;
      var ua = u0 + L * k / nu, ub = u0 + L * (k + 1) / nu;
      var ca = mulc(tint, ao(ya) + e), cb = mulc(tint, ao(yb) + e);
      qv(S, [b[0], ya, b[1]], [a[0], ya, a[1]], [a[0], yb, a[1]], [b[0], yb, b[1]], N, [ca, ca, cb, cb],
        [[ub / T[0], ya / T[1]], [ua / T[0], ya / T[1]], [ua / T[0], yb / T[1]], [ub / T[0], yb / T[1]]]);
    }
  }
  return u0;
}
function ringFace(S, P, Q, y, up, tint, T) {
  var n = P.length, i;
  for (i = 0; i < n; i++) {
    var a = P[i], b = P[(i + 1) % n], A = Q[i], B = Q[(i + 1) % n];
    var N = up ? [0, 1, 0] : [0, -1, 0];
    var ua = [a[0] / T[0], a[1] / T[1]], ub = [b[0] / T[0], b[1] / T[1]];
    var uA = [A[0] / T[0], A[1] / T[1]], uB = [B[0] / T[0], B[1] / T[1]];
    if (up) qv(S, [a[0], y, a[1]], [b[0], y, b[1]], [B[0], y, B[1]], [A[0], y, A[1]], N, [tint, tint, tint, tint], [ua, ub, uB, uA]);
    else qv(S, [A[0], y, A[1]], [B[0], y, B[1]], [b[0], y, b[1]], [a[0], y, a[1]], N, [tint, tint, tint, tint], [uA, uB, ub, ua]);
  }
}
function roofDeck(S, P, y, tint, T) {
  var n = P.length, cx = 0, cz = 0, i;
  for (i = 0; i < n; i++) { cx += P[i][0]; cz += P[i][1]; }
  cx /= n; cz /= n;
  for (i = 0; i < n; i++) {
    var a = P[i], b = P[(i + 1) % n];
    S.tri([cx, y, cz], [b[0], y, b[1]], [a[0], y, a[1]], [0, 1, 0], tint,
      [[cx / T[0], cz / T[1]], [b[0] / T[0], b[1] / T[1]], [a[0] / T[0], a[1] / T[1]]]);
  }
}
// 层间挑板 / 檐口：外扩 out、厚 thick
function slab(B, P, y, out, thick, tint, T, ao) {
  var Q = polyOff(P, out);
  wallBand(B.soup('concrete'), Q, y, y + thick, T, mulc(tint, 0.99), 0, ao);
  ringFace(B.soup('concrete'), P, Q, y + thick, true, mulc(tint, 0.94), T);
  ringFace(B.soup('concrete'), P, Q, y, false, mulc(tint, 0.50), T);
}
function parapet(B, P, y, h, t, tint, T, ao) {
  var Q = polyOff(P, t);
  wallBand(B.soup('concrete'), Q, y, y + h, T, mulc(tint, 0.97), 0, ao);
  ringFace(B.soup('concrete'), P, Q, y + h, true, mulc(tint, 0.93), T);
  ringFace(B.soup('concrete'), P, Q, y + h - 0.08, false, mulc(tint, 0.55), T);
}
// 有正确 UV 的轴对齐盒
var BF = [
  { N: [1, 0, 0], Ax: 1, Bx: 1, Cx: 1, Dx: 1, Ay: 0, By: 0, Cy: 1, Dy: 1, Az: 1, Bz: 0, Cz: 0, Dz: 1, uv: 'z' },
  { N: [-1, 0, 0], Ax: 0, Bx: 0, Cx: 0, Dx: 0, Ay: 0, By: 0, Cy: 1, Dy: 1, Az: 0, Bz: 1, Cz: 1, Dz: 0, uv: 'z' },
  { N: [0, 0, 1], Ax: 0, Bx: 1, Cx: 1, Dx: 0, Ay: 0, By: 0, Cy: 1, Dy: 1, Az: 1, Bz: 1, Cz: 1, Dz: 1, uv: 'x' },
  { N: [0, 0, -1], Ax: 1, Bx: 0, Cx: 0, Dx: 1, Ay: 0, By: 0, Cy: 1, Dy: 1, Az: 0, Bz: 0, Cz: 0, Dz: 0, uv: 'x' },
  { N: [0, 1, 0], Ax: 0, Bx: 1, Cx: 1, Dx: 0, Ay: 1, By: 1, Cy: 1, Dy: 1, Az: 1, Bz: 1, Cz: 0, Dz: 0, uv: 't' },
  { N: [0, -1, 0], Ax: 0, Bx: 1, Cx: 1, Dx: 0, Ay: 0, By: 0, Cy: 0, Dy: 0, Az: 0, Bz: 0, Cz: 1, Dz: 1, uv: 't' }
];
function boxUV(S, cx, cy, cz, w, h, d, col, T, skip) {
  var x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2, z0 = cz - d / 2, z1 = cz + d / 2;
  for (var f = 0; f < 6; f++) {
    if (skip && skip.indexOf(f) >= 0) continue;
    var F = BF[f], X = [x0, x1], Y = [y0, y1], Z = [z0, z1];
    var A = [X[F.Ax], Y[F.Ay], Z[F.Az]], Bp = [X[F.Bx], Y[F.By], Z[F.Bz]];
    var C = [X[F.Cx], Y[F.Cy], Z[F.Cz]], D = [X[F.Dx], Y[F.Dy], Z[F.Dz]];
    var uvs;
    if (F.uv === 't') uvs = [[A[0] / T[0], A[2] / T[1]], [Bp[0] / T[0], Bp[2] / T[1]], [C[0] / T[0], C[2] / T[1]], [D[0] / T[0], D[2] / T[1]]];
    else if (F.uv === 'z') uvs = [[A[2] / T[0], A[1] / T[1]], [Bp[2] / T[0], Bp[1] / T[1]], [C[2] / T[0], C[1] / T[1]], [D[2] / T[0], D[1] / T[1]]];
    else uvs = [[A[0] / T[0], A[1] / T[1]], [Bp[0] / T[0], Bp[1] / T[1]], [C[0] / T[0], C[1] / T[1]], [D[0] / T[0], D[1] / T[1]]];
    qv(S, A, Bp, C, D, F.N, [col, col, col, col], uvs);
  }
}

/* ---------- 色彩 ---------- */
var TINTS = {
  glass: [[0.93, 0.98, 1.02], [1.0, 1.0, 1.0], [1.0, 0.97, 0.92], [0.86, 0.95, 0.99], [0.95, 1.0, 0.96]],
  plaster: [[1.0, 0.965, 0.915], [0.955, 0.925, 0.875], [1.02, 0.99, 0.94], [0.9, 0.9, 0.905], [1.0, 0.935, 0.85]],
  brick: [[1, 0.95, 0.9], [0.9, 0.9, 0.93], [1.05, 0.95, 0.86], [0.86, 0.86, 0.87]],
  metal: [[0.92, 0.96, 1.0], [0.72, 0.66, 0.60], [1.0, 0.92, 0.82], [0.78, 0.82, 0.8], [0.62, 0.63, 0.66]],
  concrete: [[1, 1, 1], [0.92, 0.92, 0.9], [1.03, 1.0, 0.96]]
};
function pickTint(r, style) { var a = TINTS[style] || TINTS.concrete; return a[(r() * a.length) | 0]; }
function aoBase(y) { return 0.76 + 0.24 * sstep(0, 26, y); }

/* ============================================================
 * 三、建筑构件
 * ============================================================ */
// 竖向铝翅片（四个主立面）
function fins(B, w, d, y0, y1, step, tint) {
  if (y1 - y0 < 3) return;
  var S = B.soup('metal'), c = mulc(tint, 1.0), x, z, i;
  var n = Math.max(2, Math.round(w / step));
  for (i = 0; i < n; i++) {
    x = -w / 2 + (i + 0.5) * w / n;
    boxUV(S, x, (y0 + y1) / 2, d / 2 + 0.16, 0.24, y1 - y0, 0.34, c, [TW, TH]);
    boxUV(S, x, (y0 + y1) / 2, -d / 2 - 0.16, 0.24, y1 - y0, 0.34, c, [TW, TH]);
  }
  n = Math.max(2, Math.round(d / step));
  for (i = 0; i < n; i++) {
    z = -d / 2 + (i + 0.5) * d / n;
    boxUV(S, w / 2 + 0.16, (y0 + y1) / 2, z, 0.34, y1 - y0, 0.24, c, [TW, TH]);
    boxUV(S, -w / 2 - 0.16, (y0 + y1) / 2, z, 0.34, y1 - y0, 0.24, c, [TW, TH]);
  }
}
// 屋顶设备
function roofKit(B, w, d, y, tint, T, seed) {
  var S = B.soup('concrete'), r = G.rng(seed), i;
  var c = mulc(tint, 0.94);
  // 楼梯间 / 电梯机房
  boxUV(S, (r() - 0.5) * w * 0.2, y + 2.2, (r() - 0.5) * d * 0.2, Math.min(9, w * 0.34), 4.4, Math.min(7.5, d * 0.3), mulc(tint, 0.97), T);
  for (i = 0; i < 5; i++) {
    var x = (r() - 0.5) * (w - 6), z = (r() - 0.5) * (d - 6);
    if (Math.abs(x) < w * 0.17 && Math.abs(z) < d * 0.15) continue;
    boxUV(S, x, y + 0.6, z, 2.2 + r() * 2.2, 1.2 + r() * 1.1, 1.7 + r() * 1.5, mulc(c, 0.9 + 0.15 * r()), T);
  }
  // 水箱
  for (i = 0; i < 2; i++) {
    var tx = (i ? 1 : -1) * w * (0.28 + 0.08 * r()), tz = (r() - 0.5) * d * 0.5;
    S.cyl(tx, y + 1.9, tz, 1.35, 1.35, 3.8, 12, mulc(tint, 0.82), true, true);
  }
  // 天线
  S.cyl((r() - 0.5) * w * 0.1, y + 9, (r() - 0.5) * d * 0.1, 0.09, 0.14, 18, 5, mulc(tint, 0.7));
}

/* ============================================================
 * 四、建筑类型
 * ============================================================ */
// 玻璃/抹灰办公塔：裙房 + 分段退台 + 竖向翅片 + 屋顶设备
function b_office(B, r, o) {
  var w = o.w || 30, d = o.d || 28, floors = o.floors || 18;
  var style = o.style || 'glass', fh = 3.2, hb = 6.4, h = hb + floors * fh;
  var ch = Math.min(w, d) * 0.085;
  var P = rectPoly(w, d, ch), T = mkT(P);
  var tint = o.tint || pickTint(r, style);
  var ao = aoBase;
  // 裙房（外扩）
  var Q = polyOff(P, 2.6), TQ = mkT(Q);
  wallBand(B.soup('shop'), Q, 0, hb, TQ, tint, 0, ao);
  slab(B, Q, hb, 0.55, 0.42, mulc(tint, 1.02), TQ, ao);
  ringFace(B.soup('concrete'), P, polyOff(Q, 0.55), hb + 0.42, true, mulc(tint, 0.86), T);
  // 底层柱廊
  var n = Q.length, i;
  for (i = 0; i < n; i += 2) {
    var q = Q[i];
    boxUV(B.soup('concrete'), q[0] * 1.02, hb / 2, q[1] * 1.02, 0.9, hb, 0.9, mulc(tint, 0.97), T);
  }
  // 主入口雨棚
  boxUV(B.soup('concrete'), 0, 4.55, d / 2 + 3.0, Math.min(w * 0.55, 18), 0.4, 6.0, mulc(tint, 1.0), T);
  for (i = -1; i <= 1; i += 2) boxUV(B.soup('metal'), i * Math.min(w * 0.22, 6), 2.2, d / 2 + 5.4, 0.28, 4.4, 0.28, mulc(tint, 0.9), T);
  // 塔身分段
  var levels = floors > 16 ? [Math.round(floors * 0.55), Math.round(floors * 0.80), floors]
    : (floors > 9 ? [Math.round(floors * 0.72), floors] : [floors]);
  var yb = hb, Pi = P, TP = T, a0 = 0, si, k, wS = w, dS = d;
  for (si = 0; si < levels.length; si++) {
    var f = levels[si], yt = hb + f * fh;
    wallBand(B.soup(style), Pi, yb, yt, TP, tint, 0, ao);
    for (k = a0 + 2; k < f; k += 3) slab(B, Pi, hb + k * fh, 0.20, 0.24, mulc(tint, 0.96), TP, ao);
    fins(B, wS, dS, yb + 1.6, yt - 1.0, style === 'glass' ? 3.6 : 4.4, tint);
    if (si < levels.length - 1) {
      var ins = 1.0 + Math.min(w, d) * 0.055;
      var Pn = polyOff(Pi, -ins);
      wS -= ins * 2; dS -= ins * 2;
      slab(B, Pi, yt, 0.55, 0.40, mulc(tint, 1.0), TP, ao);
      var Qo = polyOff(Pi, 0.55);
      ringFace(B.soup('concrete'), Pn, Qo, yt + 0.40, true, mulc(tint, 0.88), TP);
      parapet(B, Qo, yt + 0.40, 1.05, 0.22, mulc(tint, 0.93), TP, ao);
      Pi = Pn; TP = mkT(Pi); yb = yt + 0.40; a0 = f;
    }
  }
  // 屋顶
  roofDeck(B.soup('concrete'), Pi, h, mulc(tint, 0.70), TP);
  parapet(B, Pi, h, 1.35, 0.30, mulc(tint, 0.92), TP, ao);
  roofKit(B, w, d, h, tint, TP, B.seed + 3);
  B.H = h; B.w = w; B.d = d;
}

// 住宅楼：阳台 + 空调 + 屋顶水箱
function b_res(B, r, o) {
  var w = o.w || 24, d = o.d || 20, floors = o.floors || 12;
  var style = o.style || 'plaster', fh = 3.15, hb = 6.4, h = hb + floors * fh;
  var P = rectPoly(w, d, 1.8), T = mkT(P);
  var tint = o.tint || pickTint(r, style);
  var ao = function (y) { return 0.74 + 0.26 * sstep(0, 20, y); };
  var Q = polyOff(P, 1.8), TQ = mkT(Q);
  wallBand(B.soup('shop'), Q, 0, hb, TQ, tint, 0, ao);
  slab(B, Q, hb, 0.45, 0.35, mulc(tint, 1.02), TQ, ao);
  ringFace(B.soup('concrete'), P, polyOff(Q, 0.45), hb + 0.35, true, mulc(tint, 0.85), T);
  wallBand(B.soup(style), P, hb, h, T, tint, 0, ao);
  // 阳台（前后立面，最多 9 层，2 个/面）
  var nb = w > 26 ? 2 : 2, f, i, side;
  var top = Math.min(floors, 9);
  for (f = 1; f < top; f++) {
    var y = hb + f * fh;
    for (side = -1; side <= 1; side += 2) {
      for (i = 0; i < nb; i++) {
        var x = -w / 2 + (i + 0.5) * (w / nb), z = side * (d / 2);
        boxUV(B.soup('concrete'), x, y, z + side * 0.72, 2.9, 0.17, 1.45, mulc(tint, 0.95), T);
        boxUV(B.soup('rail'), x, y + 0.66, z + side * 1.40, 2.9, 1.16, 0.06, mulc(tint, 1.02), T);
        if (i === 0 || i === nb - 1) {
          boxUV(B.soup('rail'), x + (i === 0 ? 1.42 : -1.42), y + 0.66, z + side * 0.72, 0.06, 1.16, 1.4, mulc(tint, 1.02), T);
        }
      }
    }
    if (f % 2 === 0) {                                   // 背面空调外机
      for (i = -1; i <= 1; i += 2) boxUV(B.soup('metal'), i * (w / 2 - 2.4), y + 0.75, -d / 2 - 0.34, 0.95, 0.72, 0.5, mulc(tint, 0.78), T);
    }
  }
  // 顶部檐口 + 女儿墙
  slab(B, P, h, 0.6, 0.5, mulc(tint, 1.03), T, ao);
  parapet(B, P, h + 0.5, 1.0, 0.26, mulc(tint, 0.94), T, ao);
  roofDeck(B.soup('concrete'), P, h + 0.5, mulc(tint, 0.72), T);
  var S = B.soup('concrete'), rr = G.rng(B.seed + 5);
  boxUV(S, (rr() - 0.5) * w * 0.3, h + 2.6, (rr() - 0.5) * d * 0.3, 5.0, 4.2, 4.4, mulc(tint, 0.97), T);
  for (i = 0; i < 2; i++) S.cyl((i ? 1 : -1) * w * 0.3, h + 2.0, (rr() - 0.5) * d * 0.4, 1.15, 1.15, 3.0, 10, mulc(tint, 0.84), true, true);
  B.H = h; B.w = w; B.d = d;
}

// 多层街区办公 / 商住
function b_block(B, r, o) {
  var w = o.w || 38, d = o.d || 24, floors = o.floors || 6;
  var style = o.style || 'plaster', fh = 3.3, hb = 6.4, h = hb + floors * fh;
  var P = rectPoly(w, d, 2.2), T = mkT(P);
  var tint = o.tint || pickTint(r, style), ao = aoBase;
  var Q = polyOff(P, 1.6), TQ = mkT(Q);
  wallBand(B.soup('shop'), Q, 0, hb, TQ, tint, 0, ao);
  slab(B, Q, hb, 0.5, 0.4, mulc(tint, 1.02), TQ, ao);
  ringFace(B.soup('concrete'), P, polyOff(Q, 0.5), hb + 0.4, true, mulc(tint, 0.86), T);
  wallBand(B.soup(style), P, hb, h, T, tint, 0, ao);
  for (var k = 2; k < floors; k += 2) slab(B, P, hb + k * fh, 0.18, 0.22, mulc(tint, 0.97), T, ao);
  slab(B, P, h, 0.75, 0.55, mulc(tint, 1.04), T, ao);                                    // 大檐口
  parapet(B, P, h + 0.55, 0.9, 0.24, mulc(tint, 0.92), T, ao);
  roofDeck(B.soup('concrete'), P, h + 0.55, mulc(tint, 0.72), T);
  // 入口雨棚 + 立柱
  boxUV(B.soup('concrete'), 0, 4.4, d / 2 + 2.2, Math.min(w * 0.4, 12), 0.36, 4.4, mulc(tint, 1.0), T);
  boxUV(B.soup('metal'), 0, 2.1, d / 2 + 3.9, 0.26, 4.2, 0.26, mulc(tint, 0.9), T);
  roofKit(B, w, d, h + 0.55, tint, T, B.seed + 7);
  B.H = h; B.w = w; B.d = d;
}

// 彩钢仓库：双坡屋顶 + 卷帘门 + 装卸雨棚 + 采光带
function b_warehouse(B, r, o) {
  var w = o.w || 46, d = o.d || 110, h = o.h || 14;
  var P = rectPoly(w, d, 0), T = mkT(P);
  var tint = o.tint || pickTint(r, 'metal');
  var ao = aoBase;
  wallBand(B.soup('metal'), P, 0, h, T, tint, 0, ao);
  // 混凝土勒脚
  slab(B, P, 0, 0.10, 1.0, mulc(tint, 0.80), T, ao);
  // 双坡屋面（脊沿 z）
  var rise = w * 0.17, S = B.soup('metal');
  var cR = mulc(tint, 0.52), eave = h, ridge = h + rise;
  var nu = Math.max(2, Math.round(w / 2 / 2.4)), nv = Math.max(2, Math.round(d / 2.4)), i, j;
  for (i = 0; i < 2; i++) {
    var sgn = i ? 1 : -1;
    var N = RL.nrm([sgn * rise, w / 2, 0]), sl = Math.hypot(w / 2, rise);
    for (j = 0; j < nv; j++) for (var k = 0; k < nu; k++) {
      var z0 = -d / 2 + d * j / nv, z1 = -d / 2 + d * (j + 1) / nv;
      var xa = sgn * w / 2, xb = sgn * (w / 2) * (1 - (k + 1) / nu);
      var ya = eave, yb = eave + rise * (k + 1) / nu;
      var u0 = sl * k / nu, u1 = sl * (k + 1) / nu;
      var zA = sgn > 0 ? z1 : z0, zB = sgn > 0 ? z0 : z1;
      qv(S, [xa, ya, zA], [xa, ya, zB], [xb, yb, zB], [xb, yb, zA], N, [cR, cR, cR, cR],
        [[zA / T[0], u0 / T[1]], [zB / T[0], u0 / T[1]], [zB / T[0], u1 / T[1]], [zA / T[0], u1 / T[1]]]);
    }
    // 山墙三角
    var gz = i ? d / 2 : -d / 2, gN = [0, 0, i ? 1 : -1];
    var g1 = [-w / 2, eave, gz], g2 = [w / 2, eave, gz], g3 = [0, ridge, gz];
    if (i) S.tri(g1, g2, g3, gN, mulc(tint, 0.96), [[g1[0] / T[0], eave / T[1]], [g2[0] / T[0], eave / T[1]], [0, ridge / T[1]]]);
    else S.tri(g2, g1, g3, gN, mulc(tint, 0.96), [[g2[0] / T[0], eave / T[1]], [g1[0] / T[0], eave / T[1]], [0, ridge / T[1]]]);
  }
  // 采光带（屋面）
  for (i = -1; i <= 1; i++) {
    var lx = i * w * 0.22;
    boxUV(B.soup('glass'), lx, ridge - rise * Math.abs(lx) / (w / 2) + 0.10, 0, 1.1, 0.16, d * 0.82, mulc(tint, 1.15), T);
  }
  // 卷帘门（-x 面）
  var nd = Math.max(2, Math.round(d / 26)), dw = 5.4, dh = 5.6;
  for (i = 0; i < nd; i++) {
    var dz = -d / 2 + (i + 0.5) * d / nd;
    boxUV(B.soup('metal'), -w / 2 - 0.08, dh / 2 + 1.1, dz, 0.16, dh, dw, mulc(tint, 0.52), T);
    boxUV(B.soup('metal'), -w / 2 - 0.14, dh + 1.25, dz, 0.26, 0.5, dw + 0.7, mulc(tint, 0.85), T);
  }
  // 装卸平台 + 雨棚 + 立柱
  boxUV(B.soup('concrete'), -w / 2 - 1.7, 0.56, 0, 3.4, 1.12, d * 0.9, mulc(tint, 0.88), T);
  boxUV(B.soup('metal'), -w / 2 - 3.6, 7.0, 0, 7.4, 0.42, d * 0.94, mulc(tint, 0.74), T);
  for (i = 0; i < nd; i++) {
    var cz = -d / 2 + (i + 0.5) * d / nd;
    boxUV(B.soup('metal'), -w / 2 - 6.9, 3.5, cz, 0.3, 7.0, 0.3, mulc(tint, 0.8), T);
  }
  // 落水管
  for (i = 0; i < 4; i++) {
    var px = (i & 1 ? 1 : -1) * (w / 2 - 0.35), pz = (i & 2 ? 1 : -1) * (d / 2 - 0.35);
    B.soup('metal').cyl(px, h / 2, pz, 0.11, 0.11, h, 6, mulc(tint, 0.72));
  }
  // 檐口压条
  slab(B, P, h - 0.25, 0.18, 0.3, mulc(tint, 0.78), T, ao);
  B.H = ridge; B.w = w; B.d = d;
}

// 远景塔楼（低成本）
function b_far(B, r, o) {
  var w = o.w || 26, d = o.d || 22, h = o.h || 80;
  var P = rectPoly(w, d, 1.5), T = mkT(P);
  var tint = o.tint || [0.70, 0.76, 0.86];
  wallBand(B.soup('glass'), P, 0, h, T, tint, 0, function () { return 1; });
  roofDeck(B.soup('concrete'), P, h, mulc(tint, 0.8), T);
  boxUV(B.soup('concrete'), 0, h + 2.4, 0, w * 0.34, 4.8, d * 0.3, mulc(tint, 0.9), T);
  if (r() < 0.4) B.soup('concrete').cyl(0, h + 11, 0, 0.12, 0.22, 18, 4, mulc(tint, 0.8));
  B.H = h;
}

A.kinds = { office: b_office, res: b_res, block: b_block, warehouse: b_warehouse, far: b_far };

A.building = function (kind, seed, o) {
  o = o || {};
  var r = G.rng(seed), B = { S: {}, seed: seed, H: 0 };
  B.soup = function (k) { return B.S[k] || (B.S[k] = new RL.Soup(null)); };
  var fn = A.kinds[kind] || b_block;
  fn(B, r, o);
  var yaw = o.yaw || 0, x = o.x || 0, z = o.z || 0, k;
  for (k in B.S) {
    var s = B.S[k];
    if (!s.p.length) { delete B.S[k]; continue; }
    if (yaw) s.rotY(yaw);
    s.move(x, 0, z);
  }
  return B;
};

/* ---------- 合并落地 ---------- */
A.build = function (scene, list, opt) {
  opt = opt || {};
  var mats = A.mats(), groups = {}, stats = { bld: 0, tris: 0, verts: 0, meshes: 0 };
  list.forEach(function (o, idx) {
    if (o.skip) return;
    var b = A.building(o.kind, o.seed == null ? idx * 131 + 7 : o.seed, o);
    stats.bld++;
    var gx = Math.floor((o.x || 0) / 340), gz = Math.floor((o.z || 0) / 340);
    Object.keys(b.S).forEach(function (k) {
      var s = b.S[k];
      var key = k + '|' + gx + '|' + gz;
      var gr = groups[key] || (groups[key] = { st: k, s: new RL.Soup({}) });
      gr.s.merge(s);
    });
  });
  Object.keys(groups).forEach(function (key) {
    var gr = groups[key];
    if (!gr.s.p.length) return;
    var geo = gr.s.geo(), m = new THREE.Mesh(geo, mats[gr.st] || mats.concrete);
    m.castShadow = !!opt.shadow; m.receiveShadow = true;
    m.name = 'arch_' + gr.st;
    scene.add(m);
    stats.meshes++; stats.tris += geo.index.count / 3; stats.verts += geo.attributes.position.count;
  });
  A.stats = stats;
  return stats;
};

/* ============================================================
 * 五、海港布局（避开赛道 / 堆场 / 岸壁）
 * ============================================================ */
A.harbor = function (scene, c) {
  var L = [
    // 东侧仓储带：卷帘门朝西，正对堆场
    { kind: 'warehouse', x: 432, z: -360, w: 46, d: 112, h: 15, seed: 101 },
    { kind: 'warehouse', x: 432, z: -215, w: 46, d: 112, h: 14, seed: 102 },
    { kind: 'warehouse', x: 432, z: -70, w: 46, d: 112, h: 16, seed: 103 },
    { kind: 'warehouse', x: 432, z: 70, w: 44, d: 100, h: 14, seed: 104 },
    { kind: 'warehouse', x: 432, z: 200, w: 42, d: 92, h: 15, seed: 105, yaw: Math.PI },
    // 第二排（更远，纯背景）
    { kind: 'warehouse', x: 604, z: -300, w: 48, d: 120, h: 15, seed: 106 },
    { kind: 'warehouse', x: 604, z: -140, w: 48, d: 120, h: 16, seed: 107 },
    { kind: 'warehouse', x: 604, z: 20, w: 48, d: 120, h: 14, seed: 108 },
    // 东侧办公楼 / 闸口配套
    { kind: 'office', x: 470, z: 312, w: 30, d: 30, floors: 14, style: 'glass', seed: 109 },
    { kind: 'block', x: 392, z: 332, w: 34, d: 26, floors: 5, style: 'plaster', seed: 110, yaw: 0.08 },
    // 港区小镇（东侧远景）
    { kind: 'block', x: 706, z: -250, w: 36, d: 26, floors: 6, style: 'brick', seed: 111 },
    { kind: 'block', x: 706, z: -180, w: 32, d: 24, floors: 5, style: 'plaster', seed: 112 },
    { kind: 'block', x: 706, z: -108, w: 30, d: 24, floors: 7, style: 'concrete', seed: 113 },
    { kind: 'res', x: 762, z: 20, w: 26, d: 22, floors: 10, style: 'plaster', seed: 114, yaw: 0.2 },
    { kind: 'res', x: 762, z: 92, w: 24, d: 20, floors: 9, style: 'brick', seed: 115, yaw: -0.15 },
    // 北侧塔楼群（岸线以南）
    { kind: 'office', x: 150, z: 575, w: 34, d: 30, floors: 26, style: 'glass', seed: 121, yaw: 0.12 },
    { kind: 'res', x: 60, z: 545, w: 26, d: 22, floors: 14, style: 'plaster', seed: 122, yaw: -0.18 },
    { kind: 'res', x: -45, z: 600, w: 24, d: 20, floors: 12, style: 'brick', seed: 123, yaw: 0.3 },
    { kind: 'office', x: -100, z: 540, w: 26, d: 26, floors: 18, style: 'glass', seed: 124, yaw: -0.1 },
    { kind: 'res', x: 235, z: 610, w: 28, d: 24, floors: 16, style: 'plaster', seed: 125, yaw: 0.22 },
    { kind: 'block', x: 335, z: 588, w: 36, d: 26, floors: 6, style: 'concrete', seed: 126 },
    { kind: 'block', x: -95, z: 486, w: 34, d: 24, floors: 5, style: 'plaster', seed: 127 },
    { kind: 'block', x: -40, z: 432, w: 32, d: 22, floors: 6, style: 'brick', seed: 128 }
  ];
  // 南侧 + 东侧远景天际线
  var r = G.rng(771), i;
  for (i = 0; i < 15; i++) {
    L.push({ kind: 'far', x: -100 + r() * 520, z: -760 - r() * 320, w: 22 + r() * 20, d: 20 + r() * 18, h: 55 + r() * 115, seed: 200 + i });
  }
  for (i = 0; i < 12; i++) {
    L.push({ kind: 'far', x: 900 + r() * 340, z: -680 + r() * 900, w: 24 + r() * 22, d: 20 + r() * 18, h: 50 + r() * 130, seed: 240 + i });
  }
  return A.build(scene, L, { shadow: false });
};
})();
