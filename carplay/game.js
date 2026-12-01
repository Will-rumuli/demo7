// 巴音布鲁克的干 —— 抖音小游戏入口
// 先把 tt 暴露为 wx（玩法代码沿用 wx.* 接口），再加载运行环境适配层
require('./js/tt-shim.js');
require('./js/adapter.js');

var THREE = require('./libs/three.min.js');
GameGlobal.THREE = THREE;

var MeshoptDecoder = require('./libs/meshopt.js');
GameGlobal.MeshoptDecoder = MeshoptDecoder;

require('./libs/GLTFLoader.js');
require('./libs/postprocessing.js');

require('./game/core.js');
require('./game/world.js');
require('./game/mountain.js');
require('./game/canyon.js');
require('./game/rl-core.js');
require('./game/rl-flora.js');
require('./game/rl-arch.js');
require('./game/rl-ground.js');
require('./game/dust.js');
require('./game/vehicle.js');
require('./js/ui.js');
require('./game/play.js');
