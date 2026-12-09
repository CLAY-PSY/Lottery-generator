// 深度思考：从云端获取开奖历史和算好的结果 → 核对两边对得上 → 给出结果，三步在结果框里逐段写出来，再给出一注
// 训练和预测在 GitHub Actions 里云端完成（scripts/deep_think.py）：TensorFlow 神经网络，红球 LSTM + CRF，蓝球三层 LSTM 或 LSTM + CRF。
// 网页不做任何计算，只核对：云端结果是不是按最新一期算的、开奖号码对不对得上、号码个数和范围对不对：
// 同一份开奖数据，所有设备看到的完全一样；开出新一期后，工作流把开奖数据和深度思考结果一起更新
const WEEKDAYS=["周日","周一","周二","周三","周四","周五","周六"] // 星期的写法（getUTCDay 的 0～6）
const jsonCache={} // 上次读到的文件：路径 → 内容（联网失败时用）
async function loadJSON(path){ // 读取一个数据文件：每次都向服务器确认最新版本，联网失败时用上次读到的
  try{ // 先联网取
    const response=await fetch(path,{cache:"no-cache"}) // 向服务器确认最新版本（没变时服务器只回“没变”，很快）
    if(!response.ok) throw new Error(`HTTP ${response.status}`) // 读取失败
    const data=await response.json() // 解析 JSON
    jsonCache[path]=data // 记下，联网失败时用
    return data // 返回
  }catch(error){ // 联网失败
    if(jsonCache[path]) return jsonCache[path] // 用上次读到的
    throw error // 一次都没读到过
  }
}
async function loadHistory(type){ // 读取开奖历史（data/ssq.json、data/dlt.json，每期：[期号, 日期, 红球, 蓝球]，新的在前）
  const data=await loadJSON(`data/${type}.json`) // 读取
  if(!Array.isArray(data.draws)||data.draws.length<200) throw new Error("数据不完整") // 期数太少说明文件有问题
  return data // 返回
}
try{localStorage.removeItem("deep-net-v3")}catch(error){} // 清掉旧版在浏览器里训练时存下的结果（现在由云端统一计算，用不到了）
function pad2(n){ // 号码补零成两位（随机选号也用）
  return String(n).padStart(2,"0") // 例如 7 → 07
}
async function generateDeep(){ // 深度思考：思考过程在下面的结果卡片里一段段“写”出来，想完在中间的卡片里给出这一注
  if(isRolling) return // 正在生成就忽略
  const type=getType(),rule=DEEP_RULES[type] // 开始时的彩种和规则
  isRolling=true // 标记为生成中
  showPickGhosts(true) // 一注的位置：空球呼吸，表示正在想
  toggleButtons(true) // 禁用按钮和切换
  resultInner.setAttribute("aria-busy","true") // 告诉读屏软件内容正在变化，先不播报
  const quick=matchMedia("(prefers-reduced-motion: reduce)").matches // 减弱动态效果时文字整段出现
  resultInner.innerHTML="" // 清空结果
  resultInner.className="result-inner deep" // 深度思考样式
  resultInner.scrollTop=0 // 滚回顶部
  const head=document.createElement("div") // 标题行
  head.className="deep-head" // 样式
  head.innerHTML='<span class="deep-dot"></span><span class="deep-title">深度思考中</span><span class="deep-time"></span>' // 圆点、标题（不显示实时计时）
  const title=head.querySelector(".deep-title") // 标题
  const log=document.createElement("div") // 思考过程正文
  log.className="deep-log" // 样式
  log.id="deep-log" // 供标题行的 aria-controls 引用
  resultInner.append(head,log) // 放进结果区
  const {follow}=logScroller(log) // 有新内容时滚到最新一行（往上翻看时不拽回），并更新上下渐隐
  const write=(label,text)=>new Promise(resolve=>{ // 写一段：开头是加粗的小标题，正文一个字一个字出现（每秒约 120 个字）
    const p=document.createElement("p") // 一段
    p.className="deep-p" // 样式
    if(label){const b=document.createElement("b");b.className="deep-step";b.textContent=label;p.appendChild(b)} // 小标题
    const body=document.createElement("span") // 正文
    p.appendChild(body) // 放进段落
    log.appendChild(p) // 放进思考过程
    if(quick){body.textContent=text;follow();setTimeout(()=>resolve(body),120);return} // 减弱动态效果：整段出现
    let shown=0,last=performance.now() // 已显示的字数、上一帧时间
    const step=now=>{ // 每一帧
      shown=Math.min(text.length,shown+Math.max(1,Math.round((now-last)*.12))) // 按经过的时间多显示几个字
      last=now;body.textContent=text.slice(0,shown);follow() // 显示
      if(shown<text.length) requestAnimationFrame(step) // 没写完继续
      else setTimeout(()=>resolve(body),160) // 写完停一下
    }
    requestAnimationFrame(step) // 开始
  })
  const nums=v=>v.map(pad2).join(" ") // 号码列表的写法
  const fmt=x=>x.toLocaleString("en-US") // 千位逗号
  const day=d=>`${+d.slice(5,7)} 月 ${+d.slice(8,10)} 日` // 日期的写法：2026-12-08 → 12 月 8 日
  const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>x===b[i]) // 两组号码完全一样
  const okNums=(v,[n,max])=>Array.isArray(v)&&v.length===n&&new Set(v).size===n&&v.every(y=>Number.isInteger(y)&&y>=1&&y<=max) // 个数、范围、没有重复
  let loaded=false // 数据读到没有
  try{ // 尝试
    const [data,deep]=await Promise.all([loadHistory(type),loadJSON(`data/deep-${type}.json`)]) // 第一步：从云端获取开奖历史和算好的深度思考结果
    loaded=true // 读到了
    const [issue,date,red,blue]=data.draws[0],count=data.draws.length // 开奖历史里最新的一期、总期数
    await write("第一步｜获取数据",`从云端获取${rule.name}开奖历史和深度思考结果：开奖共 ${fmt(count)} 期，最新第 ${issue} 期（${day(date)}），结果在 ${day(deep.computed)} ${deep.computed.slice(11,16)} 算好。`)
    let check,result=null,status="核对没通过" // 第二步：核对的说法，第三步：给出的结果，写完后的标题
    if(deep.latest!==issue||deep.count!==count){ // 云端结果不是按开奖历史最新的一期算的
      check=deep.latest>issue?`开奖历史只到第 ${issue} 期，云端结果已经按第 ${deep.latest} 期算好，请联网后再试一次。` // 开奖历史是旧的（联网失败时用了上次读到的）
        :`开奖历史最新是第 ${issue} 期，云端结果还是按第 ${deep.latest} 期算的：最新一期的深度思考还在计算，请过几分钟再试。` // 开出新一期，云端还在算
      status="云端还在计算" // 标题
    }else if(!same(deep.latestDraw.red,red)||!same(deep.latestDraw.blue,blue)){ // 期号对上了，开奖号码对不上
      check=`第 ${issue} 期的开奖号码和云端用的对不上，核对没通过，请过几分钟再试。`
    }else if(deep.ok!==true||!okNums(deep.red.pred,rule.red)||!okNums(deep.blue.pred,rule.blue)){ // 号码个数、范围或云端的自我检查不对
      check="号码检查没通过（个数、范围或有重复），请再试一次。"
    }else{ // 全部对得上
      check=`云端结果正是按第 ${issue} 期算的，期数和开奖号码都对得上；号码个数和范围正确，全部通过。`
      const next=new Date(deep.next+"T00:00:00Z") // 预测的那一期的开奖日期
      status="已深度思考" // 标题改成已完成（不显示用时）
      result=`云端神经网络（${deep.model}）预测 ${day(deep.next)}（${WEEKDAYS[next.getUTCDay()]}）第 ${deep.nextIssue} 期：红 ${nums(deep.red.pred)}，蓝 ${nums(deep.blue.pred)}。`
    }
    await write("第二步｜核对数据",check) // 核对的结果
    if(result){ // 核对通过
      await write("第三步｜给出结果",result) // 给出结果
      showPick({red:deep.red.pred,blue:deep.blue.pred}) // 中间的卡片填上这一注（按模型输出的顺序）
    }else showPickGhosts(false) // 核对没通过：不给出号码，恢复成空球
    title.textContent=status // 写完后的标题
    resultInner.classList.add("deep-done") // 写完了（过程留在窗口里，可以上下滑动回看）
  }catch(error){ // 获取数据失败，或者数据文件有问题
    console.warn("深度思考失败:",error) // 在控制台记录
    showPickGhosts(false) // 一注的位置恢复成空球
    resultInner.innerHTML="" // 清空
    resultInner.className="result-inner" // 普通样式
    const p=document.createElement("div") // 提示
    p.className="deep-p" // 样式
    p.style.alignSelf="stretch" // 占满宽度
    p.textContent=loaded?"深度思考出错，请再试一次":"从云端获取数据失败，请联网后重试" // 提示内容
    resultInner.appendChild(p) // 显示
  }finally{ // 无论成败
    isRolling=false // 标记为生成结束
    resultInner.removeAttribute("aria-busy") // 读屏软件播报结果
    toggleButtons(false) // 恢复按钮和切换
  }
}
