/* ============================================================
 * game.rl-ground.js —— 地面 / 水面增强层（纯程序化，零外部贴图）
 *   沥青：骨料级配（粗石 + 细砂 + 胶结料）、裂缝（含灌缝的亮黑缝）、
 *         补丁块（新旧沥青色差 + 直角接缝）、油渍；高度场转法线，
 *         粗糙度图让“石子亮、胶结料哑、灌缝反光”。
 *   海水：8 道整数频率方向波叠加成高度场 → 法线贴图；三层不同尺度/
 *         方向滚动，近处细浪远处平息；PBR 反射天空。
 *   岸线泡沫：贴岸一条宽度 3m 的泡沫带，双层贴图反向滚动 + 边缘淡出。
 * ============================================================ */
(function () {
'use strict';
var WIN = GameGlobal, THREE = WIN.THREE, G = WIN.G, TAU = Math.PI * 2;
var RL = G.RL, GR = RL.GR = {};
var rndCache = {};

/* ---------- 小工具 ---------- */
function tex(d, w, h, srgb) {
  var t = RL.dataTex(d, w, h, srgb, true);
  t.anisotropy = 8;
  return t;
}
function normalFromH(hg, w, h, k) {
  var out = new Uint8Array(w * h * 4);
  for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
    var l = hg[y * w + (x - 1 + w) % w], r = hg[y * w + (x + 1) % w];
    var dn = hg[((y - 1 + h) % h) * w + x], up = hg[((y + 1) % h) * w + x];
    var nx = (l - r) * k, ny = (dn - up) * k, il = 1 / Math.hypot(nx, ny, 1), i = (y * w + x) * 4;
    out[i] = (nx * il * 0.5 + 0.5) * 255; out[i + 1] = (ny * il * 0.5 + 0.5) * 255;
    out[i + 2] = (il * 0.5 + 0.5) * 255; out[i + 3] = 255;
  }
  return out;
}
function sByte(c) { c = c < 0 ? 0 : (c > 1 ? 1 : c); return c * 255; }

/* ---------- 沥青贴图（一个周期 6m） ---------- */
// 返回 { map, normalMap, roughnessMap }
GR.asphalt = function () {
  if (GR._as) return GR._as;
  var S = 512, N = S * S, alb = new Float32Array(N * 3), hg = new Float32Array(N), ro = new Float32Array(N);
  var r = G.rng(0x51a7), i, x, y;

  /* 1) 基体 + 骨料级配：宏观斑驳 / 粗石 / 细砂 / 胶结料 */
  for (y = 0; y < S; y++) for (x = 0; x < S; x++) {
    var u = x / S, v = y / S, idx = y * S + x;
    var macro = RL.fbm(u * 3.1, v * 3.1, 4, 11);                 // 摊铺温度差造成的大色斑
    var mid = RL.fbm(u * 19, v * 19, 3, 17);                     // 中频：石料分布不均
    var px = RL.ih(x, y, 9);                                     // 逐像素细砂
    // 粗骨料：每 ~7px 一个抖动格点，格内有概率露出一颗石头
    var cx = Math.floor(u * 74), cy = Math.floor(v * 74);
    var jx = RL.ih(cx, cy, 23), jy = RL.ih(cx, cy, 29), hs = RL.ih(cx, cy, 31);
    var dx = (u * 74 - cx - 0.2 - jx * 0.6) * 74, dy = (v * 74 - cy - 0.2 - jy * 0.6) * 74;
    var dd = Math.hypot(dx, dy);
    var stone = hs > 0.62 ? Math.max(0, 1 - dd * 0.85) * (0.55 + hs * 0.7) : 0;
    var g = 0.195 + (macro - 0.5) * 0.055 + (mid - 0.5) * 0.05 + (px - 0.5) * 0.022 + stone * 0.085;
    // 骨料偏暖灰，胶结料偏冷黑
    alb[idx * 3] = g * (1.02 + stone * 0.10);
    alb[idx * 3 + 1] = g * 1.005;
    alb[idx * 3 + 2] = g * (0.98 - stone * 0.02);
    hg[idx] = stone * 0.8 + px * 0.18 + mid * 0.12;
    ro[idx] = 0.9 - stone * 0.22 + (px - 0.5) * 0.04;
  }

  /* 2) 裂缝：随机游走细线（部分被灌缝沥青填满 → 更黑更亮） */
  function stampLine(px0, py0, ang, steps, len, wid, sealed) {
    var px = px0, py = py0;
    for (var s = 0; s < steps; s++) {
      ang += (r() - 0.5) * 0.9;
      var nx = px + Math.cos(ang) * len, ny = py + Math.sin(ang) * len;
      var rad = wid * (0.6 + 0.8 * r()), rr = Math.ceil(rad) + 1;
      for (var oy = -rr; oy <= rr; oy++) for (var ox = -rr; ox <= rr; ox++) {
        var X = Math.round(px) + ox, Y = Math.round(py) + oy;
        if (X < 0 || Y < 0 || X >= S || Y >= S) continue;
        var c = Math.max(0, rad - Math.hypot(ox, oy));
        if (c <= 0) continue;
        var id = Y * S + X, k = Math.min(1, c / rad);
        if (sealed) {
          // 灌缝：颜色更黑，粗糙度低（反光），高度下陷
          alb[id * 3] *= 1 - 0.62 * k; alb[id * 3 + 1] *= 1 - 0.64 * k; alb[id * 3 + 2] *= 1 - 0.62 * k;
          hg[id] -= 0.55 * k; ro[id] = ro[id] * (1 - k) + 0.30 * k;
        } else {
          alb[id * 3] *= 1 - 0.55 * k;
          hg[id] -= 0.45 * k; ro[id] = ro[id] * (1 - k) + 0.98 * k;
        }
      }
      px = nx; py = ny;
    }
  }
  for (i = 0; i < 7; i++) stampLine(r() * S, r() * S, r() * TAU, 24 + (r() * 30 | 0), 3.5 + r() * 4, 0.9 + r() * 1.1, r() < 0.45);

  /* 3) 补丁块：整块铣刨重铺的旧路面，边界锐利、颜色略深 */
  for (i = 0; i < 4; i++) {
    var bx = r() * S, by = r() * S, bw = 40 + r() * 130, bh = 30 + r() * 110, tint = 0.86 + r() * 0.1, ang2 = (r() - 0.5) * 0.5;
    var ca = Math.cos(ang2), sa = Math.sin(ang2);
    var x0 = Math.max(0, bx - bw), x1 = Math.min(S, bx + bw), y0 = Math.max(0, by - bh), y1 = Math.min(S, by + bh);
    for (y = y0 | 0; y < y1; y++) for (x = x0 | 0; x < x1; x++) {
      var lx = (x - bx) * ca + (y - by) * sa, ly = -(x - bx) * sa + (y - by) * ca;
      if (Math.abs(lx) > bw / 2 || Math.abs(ly) > bh / 2) continue;
      var id2 = y * S + x;
      var edge = Math.min(bw / 2 - Math.abs(lx), bh / 2 - Math.abs(ly));
      var e = edge < 1.6 ? 0.55 : 1;                             // 接缝黑线
      alb[id2 * 3] = alb[id2 * 3] * tint * e; alb[id2 * 3 + 1] = alb[id2 * 3 + 1] * tint * e; alb[id2 * 3 + 2] = alb[id2 * 3 + 2] * tint * e;
      if (edge < 1.6) { hg[id2] -= 0.4; ro[id2] = Math.min(1, ro[id2] + 0.1); }
    }
  }

  /* 4) 油渍 / 水痕：柔软的暗斑，比沥青更哑 */
  for (i = 0; i < 10; i++) {
    var ox0 = r() * S, oy0 = r() * S, or0 = 6 + r() * 22, irr = 0.45 + r() * 0.5;
    for (y = Math.max(0, (oy0 - or0) | 0); y < Math.min(S, oy0 + or0); y++) for (x = Math.max(0, (ox0 - or0) | 0); x < Math.min(S, ox0 + or0); x++) {
      var d2 = Math.hypot((x - ox0) * (1 + irr * 0.5), y - oy0) / or0;
      if (d2 > 1) continue;
      var kk = (1 - d2) * (1 - d2) * 0.5;
      var id3 = y * S + x;
      alb[id3 * 3] *= 1 - kk * 0.55; alb[id3 * 3 + 1] *= 1 - kk * 0.5; alb[id3 * 3 + 2] *= 1 - kk * 0.45;
      ro[id3] = Math.min(1, ro[id3] + kk * 0.25);
    }
  }

  var albB = new Uint8Array(N * 4), roB = new Uint8Array(N * 4);
  for (i = 0; i < N; i++) {
    albB[i * 4] = sByte(alb[i * 3]); albB[i * 4 + 1] = sByte(alb[i * 3 + 1]); albB[i * 4 + 2] = sByte(alb[i * 3 + 2]); albB[i * 4 + 3] = 255;
    var rv = sByte(ro[i]); roB[i * 4] = rv; roB[i * 4 + 1] = rv; roB[i * 4 + 2] = rv; roB[i * 4 + 3] = 255;
  }
  GR._as = { map: tex(albB, S, S, true), normalMap: tex(normalFromH(hg, S, S, 1.5), S, S, false), roughnessMap: tex(roB, S, S, false) };
  return GR._as;
};

/* ---------- 路面材质（顶点色叠加宏观斑块 / 胶痕） ---------- */
GR.roadMat = function () {
  var t = GR.asphalt();
  var m = new THREE.MeshStandardMaterial({
    map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap,
    vertexColors: true, roughness: 1, metalness: 0.0,
    normalScale: new THREE.Vector2(0.34, 0.34)
  });
  return { mat: m, tex: t };
};

/* ---------- 海水法线：8 道方向波叠加（整数频率，可平铺） ---------- */
GR.waterNormal = function () {
  if (GR._wn) return GR._wn;
  var S = 512, waves = [], i, r = G.rng(0x7ea5);
  for (i = 0; i < 8; i++) {
    var fx = Math.round((r() - 0.5) * 10), fy = Math.round((r() - 0.5) * 10);
    if (!fx && !fy) fx = 2;
    waves.push({ fx: fx, fy: fy, a: 1 / Math.hypot(fx, fy), ph: r() * TAU });
  }
  var amp = 0;
  for (i = 0; i < waves.length; i++) amp += waves[i].a;
  var inv = 1 / amp;
  GR._wn = RL.normalTile('gr-sea-n', S, function (u, v) {
    var s = 0;
    for (var k = 0; k < waves.length; k++) { var w = waves[k]; s += w.a * Math.sin(TAU * (w.fx * u + w.fy * v) + w.ph); }
    return 0.5 + 0.5 * s * inv;
  }, 7);
  return GR._wn;
};

/* ---------- 海面网格（PBR + 三层滚动法线） ---------- */
GR.water = function (c) {
  var nrm = GR.waterNormal();
  var holder = { uniforms: { time: { value: 0 } } };
  var mat = new THREE.MeshStandardMaterial({
    color: 0x0a1d26, roughness: 0.045, metalness: 0.0, normalMap: nrm,
    normalScale: new THREE.Vector2(0.42, 0.42), envMapIntensity: 1.15
  });
  mat.onBeforeCompile = function (sh) {
    sh.uniforms.time = holder.uniforms.time;
    sh.fragmentShader = 'uniform float time;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>',
      THREE.ShaderChunk.normal_fragment_maps.replace('vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;', [
        'vec2 n1 = texture2D( normalMap, vUv + time * vec2( 0.019, 0.012 ) ).xy * 2.0 - 1.0;',
        'vec2 n2 = texture2D( normalMap, vUv * 0.27 + time * vec2( -0.007, 0.010 ) ).xy * 2.0 - 1.0;',
        'vec2 n3 = texture2D( normalMap, vUv * 2.9 + time * vec2( 0.031, -0.026 ) ).xy * 2.0 - 1.0;',
        'float fade = 1.0 - 0.72 * smoothstep( 30.0, 900.0, length( vViewPosition ) );',
        'vec3 mapN = vec3( ( n1 * 0.8 + n2 * 1.05 + n3 * 0.42 ) * fade, 1.0 );'
      ].join('\n')));
  };
  mat.customProgramCacheKey = function () { return 'rl-gr-sea'; };
  var geo = new THREE.PlaneGeometry(12000, 12000, 1, 1);
  G.scaleUV(geo, 12000 / 9, 12000 / 9);
  var mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, G.WATER_Y, 0);
  mesh.receiveShadow = true;
  G.waterMats.push(holder);
  return mesh;
};

/* ---------- 岸线泡沫贴图（256×64，白色团块 + 破口） ---------- */
GR.foamTex = function () {
  if (GR._ft) return GR._ft;
  var W = 256, H = 64, d = new Uint8Array(W * H * 4), x, y;
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    var u = x / W, v = y / H;
    var n = RL.fbm(u * 8, v * 5, 3, 71) * 0.62 + RL.fbm(u * 26, v * 14, 2, 73) * 0.38;
    var band = G.SS(1.0, 0.15, Math.abs(v - 0.45));               // 中间厚、两边薄
    var a = G.SS(0.42, 0.72, n) * band;
    var i = (y * W + x) * 4;
    d[i] = 236; d[i + 1] = 243; d[i + 2] = 242; d[i + 3] = a * 235;
  }
  GR._ft = tex(d, W, H, false);
  GR._ft.wrapS = GR._ft.wrapT = THREE.RepeatWrapping;
  return GR._ft;
};

/* ---------- 岸线泡沫带（两层反向滚动的泡沫图，边缘淡出） ---------- */
GR.foam = function (c) {
  var ft = GR.foamTex(), holder = { uniforms: { time: { value: 0 } } };
  var mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: ft }, uTime: holder.uniforms.time, uOpacity: { value: 0.9 } },
    transparent: true, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: [
      'uniform sampler2D map; uniform float uTime; uniform float uOpacity; varying vec2 vUv;',
      'void main(){',
      '  float a = texture2D(map, vUv + vec2(uTime * 0.030, 0.0)).a;',
      '  float b = texture2D(map, vUv * vec2(0.63, 1.8) + vec2(-uTime * 0.017, uTime * 0.013)).a;',
      '  float f = smoothstep(0.10, 0.82, a * 0.75 + b * 0.55);',
      '  f *= smoothstep(0.02, 0.30, vUv.y) * smoothstep(0.02, 0.30, 1.0 - vUv.y);',
      '  gl_FragColor = vec4(vec3(0.93, 0.955, 0.95), f * uOpacity);',
      '}'
    ].join('\n')
  });
  var grp = new THREE.Group(), QX = c.QX, NZ = c.NZ, y = G.WATER_Y + 0.05, W = 3.4;
  function strip(len, cx, cz, rot) {
    var geo = new THREE.PlaneGeometry(len, W, 1, 1);
    geo.rotateX(-Math.PI / 2);
    geo.rotateY(rot);
    geo.translate(cx, y, cz);
    // u 沿长度方向按 7m 一个周期重复（贴图本身 RepeatWrapping）
    var uv = geo.attributes.uv;
    for (var i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * len / 7);
    var mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 2;
    grp.add(mesh);
  }
  // 西岸壁（x = QX，海在 x < QX）：带长沿 z（rot=90°），中心在 QX - W/2
  strip(NZ + 1800, QX - W / 2 + 0.2, (NZ - 1800) / 2, Math.PI / 2);
  // 北岸壁（z = NZ，海在 z > NZ）：带长沿 x（rot=0），中心在 NZ + W/2
  strip(3400 - QX, (QX + 3400) / 2, NZ + W / 2 - 0.2, 0);
  G.waterMats.push(holder);
  return grp;
};

/* ---------- 一次性接线（世界构建完毕时调用） ---------- */
GR.install = function (c) {
  c.scene.add(GR.water(c));
  c.scene.add(GR.foam(c));
};
})();
