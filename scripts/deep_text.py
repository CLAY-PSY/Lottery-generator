#!/usr/bin/env python3
# 深度思考的思考过程（云端写好，网页照原样逐字显示）：按 deep_think.py 算好的结果，写出简洁的几步和自我检查。
# 这里只管文字，不碰模型：改了这个文件，云端只按已经算好的结果重写文字，不重新训练，号码不变。
from datetime import date  # 日期
from decimal import ROUND_HALF_UP, Decimal  # 四舍五入（Python 的 round 是“银行家舍入”，6.25 会变成 6.2）

WEEKDAYS = "周一 周二 周三 周四 周五 周六 周日".split()  # 星期的写法（weekday() 的 0～6）


def fixed(x, digits):  # 四舍五入保留几位小数，例如 fixed(6.25, 1) → "6.3"
    return str(Decimal(repr(x)).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))


def next_issue(latest, next_date):  # 下一期的期号：同一年加 1，跨年从 001 开始
    return str(int(latest) + 1) if next_date[:4] == latest[:4] else next_date[:4] + "001"


def think(game, r):  # 写出思考过程和自我检查：返回 [[小标题, 正文], ...] 和是否通过
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    R, B, one = r["red"], r["blue"], kb == 1  # 红球、蓝球的结果，蓝球是不是只有一个号
    nums = lambda v: " ".join(f"{n:02d}" for n in v)  # 号码列表的写法：补零成两位
    nxt = date.fromisoformat(r["next"])  # 下一期预计的开奖日期
    ok = all(len(v) == n and len(set(v)) == n and all(isinstance(x, int) and 1 <= x <= top for x in v)
             for v, n, top in ((R["pred"], kr, mr), (B["pred"], kb, mb)))  # 自我检查：个数、范围、没有重复
    blue_test = (f"蓝球猜中 {fixed(B['posRate'] * 100, 1)}%（理论 {fixed(100 / mb, 1)}%）" if one else
                 f"蓝球平均每期中 {fixed(B['hitPer'], 2)} 个（理论 {fixed(kb * kb / mb, 2)} 个）")  # 蓝球的检验成绩
    steps = [
        ["思路", f"用神经网络分析 {r['count']:,} 期开奖（{r['first']} 至 {r['last']}），"
                 f"预测 {nxt.month} 月 {nxt.day} 日（{WEEKDAYS[nxt.weekday()]}）第 {next_issue(r['latest'], r['next'])} 期。"],
        ["第一步｜整理样本", f"连续 3 期推下一期，最近 70% 的开奖做训练（{R['train']:,} 组），更早的 30% 做检验（{R['test']:,} 组）。"],
        ["第二步｜搭建模型", f"{'红球 LSTM + CRF，蓝球三层 LSTM' if one else '红球、蓝球都用 LSTM + CRF'}，"
                           f"共约 {fixed((R['params'] + B['params']) / 1e4, 1)} 万个参数。"],
        ["第三步｜训练模型", "从最新一期往前，每组训练样本用 Adam 修正一次参数，全部训练样本学一遍。"],
        ["第四步｜检验成绩", f"红球平均每期中 {fixed(R['hitPer'], 2)} 个（理论 {fixed(kr * kr / mr, 2)} 个），{blue_test}。"],
        ["第五步｜预测下一期", f"红 {nums(R['pred'])}，蓝 {nums(B['pred'])}。"],
        ["第六步｜自我检查", "号码个数和范围正确，全部通过。" if ok else "有一项没通过，请再试一次。"],
    ]
    return steps, ok
