// 深度思考：获取数据 → 核对数据 → 核对号码 → 读取预测 → 给出结果，五步在结果框里各一句话，每步下面一条进度条，正好占满结果框；
// 走完后号码直接出现在中间的卡片上
// 训练和预测在 GitHub Actions 里云端完成（scripts/deep_think.py）：TensorFlow 神经网络，红球 LSTM + CRF，蓝球三层 LSTM 或 LSTM + CRF。
// 网页不做任何计算，只核对：云端结果是不是按最新一期算的、开奖号码对不对得上、号码个数和范围对不对：
// 同一份开奖数据，所有设备看到的完全一样；开出新一期后，工作流把开奖数据和深度思考结果一起更新
// 进度条是真实的进度：第一步按已经下载到的开奖期数走（边下载边数）；后面四步按已经核对完的项数走（开奖历史一期一项、号码一个一项），
// 每一帧核对一批，核对完一项进度条才往前走一格；哪一项没通过，进度条就停在那里变灰，再写出没通过的原因
// 从云端读到的每一项都先检查格式（期号是 7 位数字、号码是范围内的整数等），不对就不显示；文字都用 textContent 写入
const jsonCache={} // 上次读到的文件：路径 → 内容（联网失败时用）
const MAX_TEXT=8e6 // 一个数据文件最多 800 万个字（现在不到 20 万），异常大的文件不读
async function loadJSON(path,onText){ // 读取一个数据文件：每次都向服务器确认最新版本，联网失败时用上次读到的；onText：边下载边收到已经下载的内容（算进度用）
  try{ // 先联网取
    const response=await fetch(path,{cache:"no-cache"}) // 向服务器确认最新版本（没变时服务器只回“没变”，很快）
    if(!response.ok) throw new Error(`HTTP ${response.status}`) // 读取失败
    let text="" // 已经下载的内容
    if(onText&&response.body&&response.body.getReader&&typeof TextDecoder!=="undefined"){ // 浏览器支持边下载边读
      const reader=response.body.getReader(),decoder=new TextDecoder() // 读取器、UTF-8 解码器
      for(;;){ // 一块一块读
        const {done,value}=await reader.read() // 下一块
        if(done) break // 下载完了
        text+=decoder.decode(value,{stream:true}) // 解码（一个字跨两块也不会乱）
        if(text.length>MAX_TEXT) throw new Error("数据文件太大") // 异常大的文件不读
        onText(text) // 报告已经下载的内容
      }
      text+=decoder.decode() // 收尾
    }else text=await response.text() // 不支持时一次读完
    if(text.length>MAX_TEXT) throw new Error("数据文件太大") // 异常大的文件不读
    const data=JSON.parse(text) // 解析 JSON
    jsonCache[path]=data // 记下，联网失败时用
    return data // 返回
  }catch(error){ // 联网失败
    if(jsonCache[path]) return jsonCache[path] // 用上次读到的
    throw error // 一次都没读到过
  }
}
async function loadHistory(type,onText){ // 读取开奖历史（data/ssq.json、data/dlt.json，每期：[期号, 日期, 红球, 蓝球]，新的在前）
  const data=await loadJSON(`data/${type}.json`,onText) // 读取
  if(!data||!Array.isArray(data.draws)||data.draws.length<200) throw new Error("数据不完整") // 期数太少说明文件有问题
  return data // 返回
}
function drawCounter(){ // 边下载边数已经下载到多少期：文件开头的 "count" 是总期数，每一期以 ["7 位期号" 开头
  const c={seen:0,total:0},re=/\["\d{7}"/g // 已经下载的期数、总期数；一期的开头
  let from=0 // 下次从哪里接着数
  c.feed=text=>{ // 收到新下载的内容时
    if(!c.total){const m=/"count":(\d+)/.exec(text);if(m) c.total=+m[1]} // 先找到总期数
    re.lastIndex=from // 从上次数到的地方接着数
    for(let m;(m=re.exec(text));){c.seen++;from=re.lastIndex} // 每找到一期加一
    from=Math.max(from,text.length-9) // 末尾可能只下载了半个期号，下次从这里接着数（不会重复数）
  }
  return c
}
try{localStorage.removeItem("deep-net-v3")}catch(error){} // 清掉旧版在浏览器里训练时存下的结果（现在由云端统一计算，用不到了）
const isIssue=x=>typeof x==="string"&&/^\d{7}$/.test(x) // 期号：7 位数字，例如 2026141
const okNums=(v,[n,max])=>Array.isArray(v)&&v.length===n&&new Set(v).size===n&&v.every(y=>Number.isInteger(y)&&y>=1&&y<=max) // 号码个数、范围、没有重复
function checkDeep(deep){ // 检查深度思考结果文件的格式，不对就报错（不显示）
  const ok=deep&&typeof deep==="object"&&isIssue(deep.latest)&&isIssue(deep.nextIssue)&&Number.isInteger(deep.count) // 结果对应的期号、期数，预测的期号
    &&deep.latestDraw&&Array.isArray(deep.latestDraw.red)&&Array.isArray(deep.latestDraw.blue) // 结果里记下的最新一期号码
    &&deep.red&&deep.blue&&Array.isArray(deep.red.pred)&&Array.isArray(deep.blue.pred) // 预测的号码
  if(!ok) throw new Error("深度思考结果不完整") // 文件有问题
}
async function generateDeep(){ // 深度思考：五步在下面的结果框里逐字打出，每步下面一条真实进度的进度条，完成后号码直接出现在中间的卡片里
  if(isRolling) return // 正在生成就忽略
  const type=getType(),rule=DEEP_RULES[type],[kr,mr]=rule.red,[kb,mb]=rule.blue // 开始时的彩种和规则：红球、蓝球的个数和范围
  isRolling=true // 标记为生成中
  showPickGhosts(true) // 一注的位置：空球呼吸，表示正在想
  toggleButtons(true) // 禁用按钮和切换
  resultInner.setAttribute("aria-busy","true") // 告诉读屏软件内容正在变化，先不播报
  const quick=matchMedia("(prefers-reduced-motion: reduce)").matches // 减弱动态效果时文字整句出现、核对不分帧，不停顿
  const {title,log}=processWindow("深度思考中") // 过程窗口：标题行 + 正文
  log.classList.add("steps") // 五步 + 进度条的排版（行高、间距固定，正好占满结果框）
  const probe=document.createElement("p") // 量一下最长的一句有多宽：屏幕窄时把字调小，每句都不换行
  probe.className="deep-p" // 和正文一样的样式
  probe.style.cssText="position:absolute;visibility:hidden;white-space:nowrap" // 不显示、不换行
  const probeLabel=document.createElement("b") // 最长的一句的小标题
  probeLabel.className="deep-step" // 样式
  probeLabel.textContent="第五步｜给出结果" // 小标题
  probe.append(probeLabel,"号码个数和范围正确，全部通过。") // 最长的一句
  log.appendChild(probe) // 放进去才量得出来
  const room=log.clientWidth-parseFloat(getComputedStyle(log).paddingLeft)-2,need=probe.getBoundingClientRect().width // 一行能放多宽、最长的一句要多宽
  probe.remove() // 量完拿掉
  if(need>room) log.style.fontSize=`${Math.max(9.5,12.5*room/need).toFixed(2)}px` // 放不下：按比例把字调小（最小 9.5px）
  const {follow}=logScroller(log) // 有新内容时滚到最新一行（往上翻看时不拽回），并更新上下渐隐
  const frames=k=>quick?Promise.resolve():new Promise(resolve=>{const f=()=>--k>0?requestAnimationFrame(f):resolve();requestAnimationFrame(f)}) // 等 k 帧（减弱动态效果时不等）
  const row=label=>{ // 新起一步：先只出现加粗的小标题，返回把这一步的话一个字一个字打出来的方法（每秒约 30 个字）
    const p=document.createElement("p") // 一段
    p.className="deep-p" // 样式
    const b=document.createElement("b") // 小标题
    b.className="deep-step" // 样式
    b.textContent=label // 例如“第一步｜获取数据”
    const body=document.createElement("span") // 这句话
    p.append(b,body) // 小标题和这句话
    log.appendChild(p) // 放进结果框
    follow() // 滚到最新一行
    return text=>new Promise(resolve=>{ // 打出这一步的话
      if(quick){body.textContent=text;follow();resolve();return} // 减弱动态效果：整句出现
      const start=performance.now() // 开始打字的时间
      const tick=now=>{ // 每一帧
        const shown=Math.min(text.length,Math.floor((now-start)/33)+1) // 每 33 毫秒多一个字
        body.textContent=text.slice(0,shown);follow() // 显示
        if(shown<text.length) requestAnimationFrame(tick) // 没打完继续
        else setTimeout(resolve,120) // 打完停一下
      }
      requestAnimationFrame(tick) // 开始
    })
  }
  const bar=()=>{ // 在这一步下面加一条进度条，返回设置进度的方法
    const track=document.createElement("div") // 进度条的槽
    track.className="deep-bar" // 样式
    track.setAttribute("role","progressbar") // 告诉读屏软件这是进度条
    track.setAttribute("aria-valuemin","0") // 最小
    track.setAttribute("aria-valuemax","100") // 最大
    track.setAttribute("aria-valuenow","0") // 现在
    const fill=document.createElement("i") // 走过的部分
    track.appendChild(fill) // 放进槽里
    log.appendChild(track) // 放进结果框
    follow() // 滚到最新一行
    return {
      set(x){fill.style.transform=`scaleX(${x})`;track.setAttribute("aria-valuenow",Math.round(x*100))}, // 进度设为 x（0～1）
      fail(){track.classList.add("fail")}, // 核对没通过：进度条停在这里变灰
    }
  }
  const runChecks=async(b,n,check)=>{ // 真实地逐项核对 n 项：check(i) 返回第 i 项通没通过；进度条按已经核对完的项数走；返回第一项没通过的序号，全部通过返回 -1
    const per=n>40?Math.ceil(n/24):1,gap=n>40?1:3 // 开奖历史分成 24 批、每帧核对一批；号码每 3 帧核对一个
    for(let i=0;i<n;){ // 一批一批核对
      for(const end=Math.min(n,i+per);i<end;i++) if(!check(i)){b.set(i/n);return i} // 没通过：进度条停在已经核对完的地方
      b.set(i/n) // 核对完这一批
      await frames(gap) // 下一帧再核对下一批（进度条画出来）
    }
    return -1 // 全部通过
  }
  const step=async(label,n,check,pass,fail)=>{ // 一步：小标题 → 进度条跟着核对走 → 打出结论；fail(i) 给出第 i 项没通过时的 [话, 标题]
    const say=row(label),b=bar() // 小标题、进度条
    await frames(2) // 进度条先画出来
    const bad=await runChecks(b,n,check) // 逐项核对
    if(bad<0){await say(pass);return true} // 全部通过：打出结论
    b.fail() // 进度条变灰
    const [text,head]=fail(bad) // 没通过的原因、标题
    title.textContent=head // 标题改成没通过
    await say(text) // 打出原因
    return false // 停在这一步
  }
  let loaded=false // 数据读到没有
  try{ // 尝试
    const say1=row("第一步｜获取数据"),bar1=bar(),hist=drawCounter() // 第一步：小标题、进度条（马上出来，跟着下载走）、数已经下载到多少期
    let deepDone=false // 深度思考结果下载完没有
    const show1=()=>bar1.set(hist.total?(Math.min(hist.seen,hist.total)+(deepDone?1:0))/(hist.total+1):0) // 进度 = （已经下载的期数 + 结果文件）÷（总期数 + 1）
    const loading=Promise.all([ // 马上开始从云端获取开奖历史和算好的深度思考结果
      loadHistory(type,text=>{hist.feed(text);show1()}).then(d=>{hist.total=hist.seen=d.draws.length;show1();return d}), // 开奖历史：边下载边数期数
      loadJSON(`data/deep-${type}.json`).then(d=>{deepDone=true;show1();return d}), // 深度思考结果（很小，一下就完）
    ])
    loading.catch(()=>{}) // 打字期间就失败的，等下面 await 时再处理
    await say1("正在从云端获取最新训练数据") // 打字的同时在下载
    const [data,deep]=await loading // 等下载完（进度条走满）
    loaded=true // 读到了
    await frames(8) // 让走满的进度条画出来
    checkDeep(deep) // 结果文件的格式不对就不往下走
    const draws=data.draws,count=draws.length,[issue,,red,blue]=Array.isArray(draws[0])?draws[0]:[] // 开奖历史、总期数、最新的一期
    const goodDraw=(d,i)=>Array.isArray(d)&&d.length===4&&isIssue(d[0])&&/^\d{4}-\d{2}-\d{2}$/.test(d[1])&&okNums(d[2],rule.red)&&okNums(d[3],rule.blue)&&(i===0||d[0]<draws[i-1][0]) // 一期开奖：格式、号码、期号比后一期小
    const cloud=[...deep.latestDraw.red,...deep.latestDraw.blue] // 云端用的最新一期号码
    const pred=j=>j<kr?deep.red.pred[j]:deep.blue.pred[j-kr] // 预测的第 j 个号码（先红后蓝）
    const nextOk=deep.nextIssue===String(+issue+1)||deep.nextIssue===`${+String(issue).slice(0,4)+1}001` // 预测的是下一期（同一年加 1，跨年从 001 开始）
    const inRange=j=>{const [list,k,top]=j<kr?[deep.red.pred,j,mr]:[deep.blue.pred,j-kr,mb],x=list[k];return Number.isInteger(x)&&x>=1&&x<=top&&list.indexOf(x)===k} // 第 j 个号码在范围内、前面没有重复
    const passed= // 后面四步，一步没通过就停下
      await step("第二步｜核对数据",count+1,i=>i<count?goodDraw(draws[i],i):deep.latest===issue&&deep.count===count, // 每一期开奖历史，最后核对云端结果是不是按最新一期算的
        `云端结果是按第 ${issue} 期算的`,i=>i<count?["开奖历史有错误，请联网再试","核对没通过"] // 开奖历史本身有错
          :deep.latest>issue?["开奖历史不是最新，请联网再试","核对没通过"]:[`第 ${issue} 期还在计算，请稍后`,"云端还在计算"]) // 开奖历史是旧的（联网失败时用了上次读到的），或者开出新一期、云端还在算
      &&await step("第三步｜核对号码",kr+kb,i=>cloud.length===kr+kb&&cloud[i]===(i<kr?red[i]:blue[i-kr]), // 云端用的开奖号码和开奖历史一个一个对
        `第 ${issue} 期开奖号码一致`,()=>[`第 ${issue} 期开奖号码对不上`,"核对没通过"])
      &&await step("第四步｜读取预测",1+kr+kb,i=>i?Number.isInteger(pred(i-1)):nextOk, // 预测的期号，再一个一个读出预测的号码
        `神经网络预测第 ${deep.nextIssue} 期`,i=>[i?"预测结果不完整，请再试一次。":"预测的期号对不上，请再试一次。","核对没通过"])
      &&await step("第五步｜给出结果",kr+kb+1,i=>i<kr+kb?inRange(i):deep.ok===true&&deep.red.pred.length===kr&&deep.blue.pred.length===kb, // 每个号码的范围和重复，最后是个数和云端的自我检查
        "号码个数和范围正确，全部通过。",()=>["有一项没通过，请再试一次。","核对没通过"])
    if(passed){ // 全部通过
      title.textContent="已深度思考" // 标题改成已完成
      showPick({red:deep.red.pred,blue:deep.blue.pred}) // 号码直接出现在中间的卡片上（按模型输出的顺序）
    }else showPickGhosts(false) // 没通过：不给出号码，恢复成空球
    resultInner.classList.add("deep-done") // 完成（过程留在窗口里，可以上下滑动回看）
  }catch(error){ // 获取数据失败，或者数据文件有问题
    console.warn("深度思考失败:",error) // 在控制台记录
    showPickGhosts(false) // 一注的位置恢复成空球
    showMessage(loaded?"深度思考出错，请再试一次":"从云端获取数据失败，请联网后重试") // 提示
  }finally{ // 无论成败
    isRolling=false // 标记为生成结束
    resultInner.removeAttribute("aria-busy") // 读屏软件播报结果
    toggleButtons(false) // 恢复按钮和切换
  }
}
