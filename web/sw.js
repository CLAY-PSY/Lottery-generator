// 离线缓存：页面、样式、脚本、图标都存在手机里，打开时马上就能显示，没有网络也能用
// 手机里只留一个版本，打开时直接用它，每个文件都是同一版，不会新旧混着用。每次打开页面，都会问服务器有没有新版（见 open.js 和下面的 check）：
// 有的话把新版的文件全部下载好，换掉旧的，再通知页面换上。这个文件自己（离线缓存程序）由浏览器更新：装好新的（install），删掉旧的（activate）
// 开奖历史、深度思考结果每天都会更新，和版本无关：每次先联网取最新的，取不到（断网、服务器出错，或者网络卡住：连得上、但一直不回数据）才用上次存下的；网页应用清单（名字、图标）也一样
const CACHE="lottery-v29" // 缓存名称：缓存的文件有变化时把版本号加 1，旧缓存会被清掉（v2 加入开奖历史，v3 加入开屏图片，v4 换新图标，v5 应用改名“幸运选号”，v8 样式和脚本拆成单独的文件，v9 加入深度思考结果，v10 深度思考改用神经网络，v11 思考过程改由云端写好，v12 改成获取数据、核对数据、给出结果，逐字打出，带进度条，v13 加强安全，v14 深度思考的进度条改成真实进度，v15 深度思考的文字改成淡入，v16 去掉进度条，深度思考和随机选号都是五步逐字打出、一步一行，v17 改随机选号五步和深度思考第五步的说法，v18 随机选号五步的小标题都改成四个字、改第二步的说法，v19 深度思考第二步改成“云端结果按第几期算”，大乐透随机选号第四步改说法，v20 大乐透随机选号第四步加一个空格，v21 全面检查后修正：页面跳转交给浏览器、等缓存存完，读屏标签，v22 标题、小标题、出错提示也逐字打出，v23 再次检查后去掉被覆盖、不起作用的样式，改正过时的注释，v24 横屏屏幕太矮时过程窗口变矮（标题和卡片不再被切掉）、窄横屏按钮的字不折行、转屏后过程重新调字号、字符编码声明移到文件开头，v25 iPhone 的 Safari 横屏、转屏后，iPad 分屏时，内容不再往下移、被切掉；网络卡住、服务器出错时也用缓存，不再一直等；屏幕矮、屏幕窄、安卓分屏时的版式，转屏后的渐隐，连点不同按钮，安卓微信里保存图片等修正，v26 去掉开屏页，脚本等样式到齐再运行、运行完再显示页面，手机正忙时双击“保存图片”不会把预览关掉，v27 主屏幕 App 打开后内容不再往下移，v28 打开时页面淡出来，v29 打开时直接用手机里存好的，有新版就下载好、删掉旧版、自动换上，打开时不再闪；v6、v7 用过，跳过）
const PAGE=[ // 页面、样式、脚本：换新版时必须全部取到，有一个取不到就先不换
  "./index.html", // 页面本身
  "./css/base.css", // 样式
  "./css/layout.css", // 样式
  "./css/glass.css", // 样式
  "./css/controls.css", // 样式
  "./css/process.css", // 样式
  "./css/buttons.css", // 样式
  "./css/balls.css", // 样式
  "./css/landscape.css", // 样式
  "./css/save-dialog.css", // 样式
  "./js/ios-app.js", // 脚本
  "./js/open.js", // 脚本
  "./js/gestures.js", // 脚本
  "./js/common.js", // 脚本
  "./js/pick-card.js", // 脚本
  "./js/random-pick.js", // 脚本
  "./js/deep-think.js", // 脚本
  "./js/save-image.js", // 脚本
  "./js/liquid-glass.js", // 脚本
  "./js/main.js" // 脚本
]
const EXTRA=[ // 其他文件：换新版时直接用旧版里存着的，没有才下载；取不到也不影响换新版
  "./manifest.webmanifest", // 网页应用清单
  "./icons/apple-touch-icon.png?v=2", // 主屏幕图标（地址和页面里引用的一致，带版本号）
  "./icons/icon-192.png?v=2", // 192 图标
  "./icons/icon-512.png?v=2", // 512 图标
  "./icons/icon-maskable-512.png?v=2", // 安卓自适应图标
  "./icons/favicon-32.png?v=2", // 标签页图标
  "./data/ssq.json", // 双色球开奖历史（深度思考用）
  "./data/dlt.json", // 大乐透开奖历史
  "./data/deep-ssq.json", // 双色球深度思考结果（服务器算好）
  "./data/deep-dlt.json" // 大乐透深度思考结果
]
const HOME=new URL("./",self.location).pathname // 首页的路径
const DATA_WAIT=15000 // 先联网的文件（开奖历史、深度思考结果、网页应用清单）：最多等 15 秒，还没有回应就用上次存下的（尽量用最新的，所以多等一会儿；要比 deep-think.js 里的 20 秒短）
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)) // 等一会儿
const within=(ms,work)=>Promise.race([work,sleep(ms).then(()=>{throw new Error("等太久")})]) // 给一件事限定时间，到时间还没做完就算失败：网络卡住时，请求可能一直没有结果
const hold=(event,work)=>{try{event.waitUntil(within(30000,work).catch(()=>{}))}catch(error){}} // 让浏览器等这件事做完再停掉离线缓存，最多 30 秒（没做完的事会挡住新的离线缓存启用）；个别浏览器这时不让再等：照样做，只是可能被提前停掉
const tell=message=>self.clients.matchAll({type:"window",includeUncontrolled:true}).then(pages=>pages.filter(page=>page.url.startsWith(self.registration.scope)).forEach(page=>page.postMessage(message))) // 告诉开着的页面（open.js 收）；同一个网址下别的网页不告诉
const cacheable=response=>response.ok&&response.type==="basic" // 能不能存：本站正常返回的内容（不存出错页、跳转和别的网站的内容）
// 带 no-cache 向服务器确认是不是最新的：GitHub Pages 的文件在浏览器缓存里能存 10 分钟，不加的话可能取到刚发布前的旧版
const ask=url=>fetch(url,{cache:"no-cache",credentials:"same-origin"}) // 从服务器取一个文件的最新版
const latest=async url=>{ // 同上，出错页当作没取到；取到的标上 no-cache（下次用之前要先问离线缓存）
  // 不标的话，页面重新打开时，浏览器会直接用内存里刚用过的样式和脚本（GitHub Pages 标的是 10 分钟内不用再问），刚换好的新版用不上，新旧还会混在一起
  const response=await ask(url) // 取来
  if(!cacheable(response)) throw new Error(`${url} HTTP ${response.status}`) // 出错页不要
  return new Response(await response.arrayBuffer(),{headers:{"content-type":response.headers.get("content-type"),"cache-control":"no-cache"}}) // 内容不变，只换说明
}
const number=text=>+(/lottery-v(\d+)/.exec(text)||[0,0])[1] // 版本号：lottery-v29 → 29
const published=()=>latest("./sw.js").then(response=>response.text()).then(number) // 服务器上现在是哪一版
const read=cache=>Promise.all(PAGE.map(url=>cache.match(url).then(hit=>hit?hit.text():""))) // 读出一个缓存里的页面、样式、脚本
async function again(url){ // 取一个文件的最新版；取不到过一会儿再试，一共试 3 次
  for(let i=1;;i++){ // 第 i 次
    try{return await within(20000,latest(url))}catch(error){if(i===3) throw error} // 取到就返回；第 3 次还取不到就算失败
    await sleep(i*500) // 等 0.5 秒、1 秒再试
  }
}
async function refresh(version){ // 把存着的页面、样式、脚本全部换成服务器上的（version 版），返回有没有变化；有一个取不到就都不换，不会只换一半
  const fresh=await Promise.all(PAGE.map(url=>again(url))) // 全部取来
  const texts=await Promise.all(fresh.map(response=>response.clone().text())) // 读出内容
  if(await published()!==version) throw new Error("服务器上正在换版本") // 取的过程中刚好发布了：取到的可能有新有旧，不要
  const cache=await caches.open(CACHE) // 现在的缓存
  const old=await read(cache) // 存着的
  if(texts.every((text,i)=>text===old[i])) return false // 都一样，不用换
  await Promise.all(PAGE.map((url,i)=>cache.put(url,fresh[i]))) // 换掉
  if(old[0]) await tell("new-version") // 原来就存着旧的（不是刚建好的空缓存）：让页面换上
  return true // 有变化
}
self.addEventListener("install",event=>{ // 安装（第一次打开，或者这个文件有了新版）：把文件存进新的缓存；页面这时用的还是原来的，互不影响
  event.waitUntil(Promise.all([ // 同时取
    refresh(number(CACHE)), // 页面、样式、脚本：有一个取不到，这次就不装，下次再试
    ...EXTRA.map(url=>caches.match(url).then(old=>old||again(url)).then(response=>caches.open(CACHE).then(cache=>cache.put(url,response))).catch(()=>{})) // 其他文件：旧版里有就直接拿过来（换图标时会改地址里的 ?v=，不会拿到旧图标）；取不到也没关系
  ]).then(()=>self.skipWaiting())) // 全部存好，马上启用
})
self.addEventListener("activate",event=>{ // 启用：删掉旧版
  event.waitUntil(caches.keys().then(async keys=>{ // 现有的缓存
    const old=keys.filter(key=>key.startsWith("lottery-")&&key!==CACHE) // 旧版的（只找自己的：同一个网址下别的网页也可能有缓存）
    const [now,...before]=await Promise.all([CACHE,...old].map(key=>caches.open(key).then(read))) // 读出新版和旧版的页面、样式、脚本
    await Promise.all(old.map(key=>caches.delete(key))) // 删掉旧版
    await self.clients.claim() // 马上接管开着的页面
    if(old.length&&!before.some(texts=>texts.every((text,i)=>text===now[i]))) await tell("new-version") // 旧版里的内容不一样，开着的页面还是旧的：让它换上。一样的话（下面的 check 已经先换好了），或者第一次安装，都不用换
  }))
})
async function check(){ // 页面打开时问：有没有新版
  try{ // 尝试
    const version=await within(10000,published()) // 问服务器
    await tell(version>number(CACHE)?"outdated":"latest") // 有新版，或者已经是最新（服务器上的版本号反而更小时，是网络上的中转服务器还没更新，也当作最新）
    if(version>number(CACHE)&&!await within(20000,refresh(version))) await tell("latest") // 有新版就换上；都一样（以前已经换过，只是新的离线缓存还没启用）就不用换
  }catch(error){await tell("failed")} // 断网、网络太差：页面过一会儿再问
}
async function recheck(){ // 保险：版本号没变，也把每个文件和服务器上的对一遍。改了文件却忘了把版本号加 1，或者存着的文件坏了时，也能换成对的
  const version=await published() // 服务器上的版本
  if(version>=number(CACHE)) await refresh(version) // 比现在的还旧时不管
}
self.addEventListener("message",event=>{ // 页面发来消息时（见 open.js）
  if(event.data==="check") hold(event,check()) // 刚打开，或者从后台回来
  if(event.data==="recheck") hold(event,recheck()) // 打开几秒后，在后台核对；取不到就算了，下次再对
})
function online(event,url){ // 先联网取最新的，取到就存下；断网、服务器出错、等太久时用上次存下的；一次都没存过，就继续等联网的结果
  const network=ask(url).then(response=>{ // 联网取
    if(cacheable(response)){ // 正常取到
      const copy=response.clone() // 留一份
      hold(event,caches.open(CACHE).then(cache=>cache.put(url,copy))) // 存下来，不挡住页面；存不进去（例如空间不够）不影响页面
    }
    return response // 返回联网取到的
  })
  hold(event,network) // 等太久先用了存下的时，也让浏览器再等一会儿，下载完好存下
  return within(DATA_WAIT,network.then(response=>{ // 限定时间
    if(response.status>=500||response.status===429) throw new Error(`HTTP ${response.status}`) // 服务器出错、访问太多被拒绝：不把出错页交给网页
    return response // 正常
  })).catch(()=>caches.match(url,{ignoreSearch:true}).then(hit=>hit||network)) // 取不到：用存下的
}
const stored=(request,key,options)=>within(3000,caches.open(CACHE).then(cache=>cache.match(key,options))).catch(()=>{}).then(hit=>hit||fetch(request)) // 用手机里存好的；没有，或者 3 秒还读不出来，就联网取
self.addEventListener("fetch",event=>{ // 页面要一个文件时
  const request=event.request // 这个请求
  const url=new URL(request.url) // 请求的网址
  if(request.method!=="GET"||url.origin!==location.origin) return // 只处理本站的 GET 请求
  const path=url.pathname // 请求的路径
  if(path.includes("/data/")||path.endsWith(".webmanifest")) event.respondWith(online(event,request.url)) // 开奖历史、深度思考结果、网页应用清单：先联网取最新的
  else if(request.mode!=="navigate") event.respondWith(stored(request,request,{ignoreSearch:/\.(css|js)$/.test(path)})) // 样式、脚本、图标：用存好的（图标的 ?v= 要对得上，换了图标才不会一直用旧的）
  else if(path===HOME||path===`${HOME}index.html`) event.respondWith(stored(request,"./index.html")) // 打开首页：用存好的（网址后面带了参数也一样）
}) // 直接打开图片等其他文件、不存在的网址：不处理，交给浏览器
