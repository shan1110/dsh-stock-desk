/**
 * 兼容入口：原来的命令 `node tools/measure-flow.mjs` 仍然可用（方法论文档引用过它），
 * 实现已并入 `measure-signal.mjs --signal=flow`。
 */
import './measure-signal.mjs';
