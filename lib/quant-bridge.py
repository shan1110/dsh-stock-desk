"""把「多策略量化研究」skill 的单股诊断转成 JSON，供插件宿主调用。

为什么需要这个文件而不是直接 `run_diagnose.py --code X`：
  那个入口只打印给人看的文本（表格 + 中文段落）。要接进插件的
  「数字全部由代码算、模型只翻译」体系，模型必须拿到**带编号的字段**，
  而不是一段要自己复述的散文 —— 复述就会走样，走样就没人能核对。

为什么放在插件里而不是 skill 里：
  skill 会升级、会被用户换掉，插件不能依赖自己改过的第三方文件。
  这里只调它公开的函数 run_diagnose(code, days)，其余一概不碰。

用法（由 lib/quant.js 调用）：
  python quant-bridge.py <skill 目录> <六位代码> [回测天数]

输出（stdout 只有一个 JSON 对象）：
  成功：run_diagnose 的原始 dict（state / signals / backtest / verdict / disclaimer）
  失败：{"error": "原因"}，并以退出码 1 结束
"""

import json
import os
import sys


def main() -> int:
    if len(sys.argv) < 3:
        print(json.dumps({"error": "参数不足：需要 <skill 目录> <代码>"}, ensure_ascii=False))
        return 1

    skill_dir = sys.argv[1]
    code = sys.argv[2]
    days = int(sys.argv[3]) if len(sys.argv) > 3 else 250

    scripts = os.path.join(skill_dir, "scripts")
    if not os.path.isdir(scripts):
        print(json.dumps({"error": f"skill 目录里没有 scripts/：{skill_dir}"}, ensure_ascii=False))
        return 1

    # sys.path 而不是 importlib 的路径魔法：skill 内部是平铺 import（from data import ...），
    # 只有把 scripts 放进 sys.path，它自己的相对结构才不会被打断
    sys.path.insert(0, scripts)

    try:
        from run_diagnose import run_diagnose
    except Exception as e:  # 依赖缺失、版本不兼容都走这里，如实报错不静默
        print(json.dumps({"error": f"加载 run_diagnose 失败：{type(e).__name__}: {e}"}, ensure_ascii=False))
        return 1

    try:
        result = run_diagnose(code, days)
    except Exception as e:
        print(json.dumps({"error": f"诊断执行失败：{type(e).__name__}: {e}"}, ensure_ascii=False))
        return 1

    if not isinstance(result, dict):
        print(json.dumps({"error": f"诊断返回了非预期类型：{type(result).__name__}"}, ensure_ascii=False))
        return 1

    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
