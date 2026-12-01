/**
 * 抖音小游戏 wx -> tt 兼容层
 * 玩法代码沿用微信小游戏的 wx.* 调用，这里在启动最早阶段把 tt.* 映射为 wx。
 * 微信环境下（存在 wx）不做任何处理，方便同一套代码继续在微信工具里跑。
 */
(function () {
  var WIN = (typeof GameGlobal !== 'undefined') ? GameGlobal
    : (typeof globalThis !== 'undefined' ? globalThis : this);
  var T = (typeof tt !== 'undefined') ? tt : WIN.tt;
  if (!T || WIN.wx) return;

  // 用原型链代理 tt：tt 后续新增的接口也能被 wx.* 访问到
  var facade;
  try { facade = Object.create(T); }
  catch (e) { facade = {}; for (var k in T) { try { facade[k] = T[k]; } catch (e2) {} } }

  function add(name, fn) {
    if (typeof facade[name] === 'function' || typeof fn !== 'function') return;
    facade[name] = fn;
  }

  // 右上角胶囊按钮：抖音不同端接口名不一致，逐个兜底，最后给零尺寸避免 UI 崩溃
  add('getMenuButtonBoundingClientRect',
    T.getMenuButtonBoundingClientRect ||
    T.getCustomButtonBoundingClientRect ||
    T.getCustomButtonBoundingCorntRect ||
    function () { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; });

  // 用户目录（GLTF 内嵌贴图落盘用）
  if (!facade.env) facade.env = T.env || { USER_DATA_PATH: 'ttfile://user' };

  // 键盘改名：抖音不支持时静默降级（ui.js 会先判断接口是否存在）
  add('showKeyboard', T.showKeyboard);
  add('hideKeyboard', T.hideKeyboard);
  add('onKeyboardInput', T.onKeyboardInput);
  add('onKeyboardConfirm', T.onKeyboardConfirm);
  add('onKeyboardComplete', T.onKeyboardComplete);

  // 其他事件与能力
  add('onWindowResize', T.onWindowResize);
  add('onHide', T.onHide);
  add('onShow', T.onShow);
  add('onError', T.onError);
  add('showToast', T.showToast);
  add('loadSubpackage', T.loadSubpackage);

  WIN.wx = facade;
  try { if (typeof globalThis !== 'undefined' && !globalThis.wx) globalThis.wx = facade; } catch (e) {}
})();
