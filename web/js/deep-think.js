// 深度思考：获取数据 → 核对数据 → 核对号码 → 读取预测 → 自我检查，五步在结果框里一步一行，逐字打出（标题、小标题、出错提示也是）；每行都不换行，五行正好占满结果框；
// 走完后号码直接出现在中间的卡片上
// 训练和预测在 GitHub Actions 里云端完成（scripts/deep_think.py）：TensorFlow 神经网络，红球 LSTM + CRF，蓝球三层 LSTM 或 LSTM + CRF。
// 网页不做任何计算，只核对：云端结果是不是按最新一期算的、开奖号码对不对得上、号码个数和范围对不对：
// 同一份开奖数据，所有设备看到的完全一样；开出新一期后，工作流把开奖数据和深度思考结果一起更新
// 每一步先逐项核对（开奖历史一期一项、号码一个一项），再逐字打出结论；哪一项没通过，就打出没通过的原因，停在这一步
// 从云端读到的每一项都先检查格式（期号是 7 位数字、号码是范围内的整数等），不对就不显示；文字都用 textContent 写入
const jsonCache={} // 上次读到的文件：路径 → 内容（联网失败时用）
const MAX_TEXT=8e6 // 一个数据文件最多 800 万个字（现在不到 20 万），异常大的文件不读
const LOAD_WAIT=20000 // 一个数据文件最多等 20 秒：网络卡住（连得上、但一直不回数据）时当作失败，不会一直停在第一步、按钮也一直点不了
async function download(path){ // 联网取一个数据文件，取到就记下
  const response=await fetch(path,{cache:"no-cache"}) // 向服务器确认最新版本（没变时服务器只回“没变”，很快）
  if(!response.ok) throw new Error(`HTTP ${response.status}`) // 读取失败
  const text=await response.text() // 读出内容
  if(text.length>MAX_TEXT) throw new Error("数据文件太大") // 异常大的文件不读
  const data=JSON.parse(text) // 解析 JSON
  jsonCache[path]=data // 记下，联网失败时用
  return data // 返回
}
async function loadJSON(path){ // 读取一个数据文件：每次都向服务器确认最新版本，联网失败或等太久时用上次读到的
  let timer // 计时器
  const late=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error("等太久")),LOAD_WAIT)}) // 到时间还没取到
  try{ // 尝试
    return await Promise.race([download(path),late]) // 先联网取
  }catch(error){ // 联网失败或等太久
    if(jsonCache[path]) return jsonCache[path] // 用上次读到的
    throw error // 一次都没读到过
  }finally{clearTimeout(timer)} // 不用再计时
}
async function loadHistory(type){ // 读取开奖历史（data/ssq.json、data/dlt.json，每期：[期号, 日期, 红球, 蓝球]，新的在前）
  const data=await loadJSON(`data/${type}.json`) // 读取
  if(!data||!Array.isArray(data.draws)||data.draws.length<200) throw new Error("数据不完整") // 期数太少说明文件有问题
  return data // 返回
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
async function generateDeep(){ // 深度思考：五步在下面的结果框里一步一行、逐字打出，完成后号码直接出现在中间的卡片里
  if(isRolling) return // 正在生成就忽略
  const type=getType(),rule=DEEP_RULES[type],[kr,mr]=rule.red,[kb,mb]=rule.blue // 开始时的彩种和规则：红球、蓝球的个数和范围
  isRolling=true // 标记为生成中
  showPickGhosts(true) // 一注的位置：空球呼吸，表示正在想
  toggleButtons(true) // 禁用按钮和切换
  resultInner.setAttribute("aria-busy","true") // 告诉读屏软件内容正在变化，先不播报
  const quick=matchMedia("(prefers-reduced-motion: reduce)").matches // 减弱动态效果时文字整句出现，不停顿
  const {title,log}=processWindow() // 过程窗口：标题行 + 正文
  fitSteps(log,[["第四步｜读取预测","预测的期号对不上，请再试一次。"],["第二步｜核对数据","第 2026143 期还在计算，请稍后"],["第五步｜自我检查","号码个数和范围正确 没有重复"]]) // 一步一行、五行占满结果框；按可能写出的最长几句（含没通过时的）定字号，屏幕窄时字调小，每句都不换行
  const {follow}=logScroller(log) // 有新内容时滚到最新一行（往上翻看时不拽回），并更新上下渐隐
  const TYPE_MS=30,PAUSE_MS=300 // 每 30 毫秒打出一个字（小标题也逐字打，每句用的时间和以前只打后半句时差不多）；每打完一句停 0.3 秒（一共 5 秒左右，和随机选号差不多）
  const typing=parts=>typeOut(parts,quick?0:parts.reduce((sum,[,text])=>sum+text.length,0)*TYPE_MS,follow).done // 按每字 30 毫秒逐字打出（减弱动态效果时一下子写完），返回打完的 Promise
  const setTitle=text=>typing([[title,text]]) // 标题改字：清空后逐字打出
  const row=async(label,text)=>{ // 新起一步：先打加粗的小标题，再接着把这一步的话一个字一个字打出来，打完停一下
    const p=document.createElement("p") // 一行
    p.className="deep-p" // 样式
    const b=document.createElement("b") // 小标题，例如“第一步｜获取数据”
    b.className="deep-step" // 样式
    const body=document.createElement("span") // 这句话
    p.append(b,body) // 小标题和这句话
    log.appendChild(p) // 放进结果框
    await typing([[b,label],[body,text]]) // 逐字打出（开始时就滚到这一行）
    if(!quick) await new Promise(resolve=>setTimeout(resolve,PAUSE_MS)) // 打完停一下（减弱动态效果时不停）
  }
  const step=async(label,n,check,pass,fail)=>{ // 一步：逐项核对 n 项，再逐字打出结论；check(i) 返回第 i 项通没通过，fail(i) 给出第 i 项没通过时的 [话, 标题]
    let done=0 // 核对通过了几项
    while(done<n&&check(done)) done++ // 逐项核对，遇到没通过的就停
    if(done===n){await row(label,pass);return true} // 全部通过：打出结论
    const [text,head]=fail(done) // 没通过的原因、标题
    await setTitle(head) // 标题改成没通过（逐字打出）
    await row(label,text) // 打出原因
    return false // 停在这一步
  }
  let loaded=false // 数据读到没有
  try{ // 尝试
    const loading=Promise.all([loadHistory(type),loadJSON(`data/deep-${type}.json`)]) // 马上开始从云端获取开奖历史和算好的深度思考结果
    loading.catch(()=>{}) // 打字期间就失败的，等下面 await 时再处理
    await setTitle("深度思考中") // 标题逐字打出（这时已经在下载）
    await row("第一步｜获取数据","正在从云端获取最新训练数据") // 打字的同时在下载
    const [data,deep]=await loading // 等下载完
    loaded=true // 读到了
    checkDeep(deep) // 结果文件的格式不对就不往下走
    const draws=data.draws,count=draws.length,[issue,,red,blue]=Array.isArray(draws[0])?draws[0]:[] // 开奖历史、总期数、最新的一期
    const goodDraw=(d,i)=>Array.isArray(d)&&d.length===4&&isIssue(d[0])&&/^\d{4}-\d{2}-\d{2}$/.test(d[1])&&okNums(d[2],rule.red)&&okNums(d[3],rule.blue)&&(i===0||d[0]<draws[i-1][0]) // 一期开奖：格式、号码、期号比后一期小
    const cloud=[...deep.latestDraw.red,...deep.latestDraw.blue] // 云端用的最新一期号码
    const pred=j=>j<kr?deep.red.pred[j]:deep.blue.pred[j-kr] // 预测的第 j 个号码（先红后蓝）
    const nextOk=deep.nextIssue===String(+issue+1)||deep.nextIssue===`${+String(issue).slice(0,4)+1}001` // 预测的是下一期（同一年加 1，跨年从 001 开始）
    const inRange=j=>{const [list,k,top]=j<kr?[deep.red.pred,j,mr]:[deep.blue.pred,j-kr,mb],x=list[k];return Number.isInteger(x)&&x>=1&&x<=top&&list.indexOf(x)===k} // 第 j 个号码在范围内、前面没有重复
    const passed= // 后面四步，一步没通过就停下
      await step("第二步｜核对数据",count+1,i=>i<count?goodDraw(draws[i],i):deep.latest===issue&&deep.count===count, // 每一期开奖历史，最后核对云端结果是不是按最新一期算的
        `云端结果按第 ${issue} 期算`,i=>i<count?["开奖历史有错误，请联网再试","核对没通过"] // 开奖历史本身有错
          :deep.latest>issue?["开奖历史不是最新，请联网再试","核对没通过"]:[`第 ${issue} 期还在计算，请稍后`,"云端还在计算"]) // 开奖历史是旧的（联网失败时用了上次读到的），或者开出新一期、云端还在算
      &&await step("第三步｜核对号码",kr+kb,i=>cloud.length===kr+kb&&cloud[i]===(i<kr?red[i]:blue[i-kr]), // 云端用的开奖号码和开奖历史一个一个对
        `第 ${issue} 期开奖号码一致`,()=>[`第 ${issue} 期开奖号码对不上`,"核对没通过"])
      &&await step("第四步｜读取预测",1+kr+kb,i=>i?Number.isInteger(pred(i-1)):nextOk, // 预测的期号，再一个一个读出预测的号码
        `神经网络预测第 ${deep.nextIssue} 期`,i=>[i?"预测结果不完整，请再试一次。":"预测的期号对不上，请再试一次。","核对没通过"])
      &&await step("第五步｜自我检查",kr+kb+1,i=>i<kr+kb?inRange(i):deep.ok===true&&deep.red.pred.length===kr&&deep.blue.pred.length===kb, // 每个号码的范围和重复，最后是个数和云端的自我检查
        "号码个数和范围正确 没有重复",()=>["有一项没通过，请再试一次。","核对没通过"])
    if(passed){ // 全部通过
      showPick({red:deep.red.pred,blue:deep.blue.pred}) // 号码直接出现在中间的卡片上（按模型输出的顺序）
      await setTitle("已深度思考") // 同时标题改成已完成（逐字打出）
    }else showPickGhosts(false) // 没通过：不给出号码，恢复成空球
    resultInner.classList.add("deep-done") // 完成（过程留在窗口里）
  }catch(error){ // 获取数据失败，或者数据文件有问题
    console.warn("深度思考失败:",error) // 在控制台记录
    showPickGhosts(false) // 一注的位置恢复成空球
    const text=loaded?"深度思考出错，请再试一次":"从云端获取数据失败，请联网后重试" // 提示
    await showMessage(text,quick?0:text.length*TYPE_MS) // 逐字打出提示，打完再恢复按钮
  }finally{ // 无论成败
    isRolling=false // 标记为生成结束
    resultInner.removeAttribute("aria-busy") // 读屏软件播报结果
    toggleButtons(false) // 恢复按钮和切换
  }
}
