# Builds site/index.html and site/zh-tw/index.html plus /assets/cut from this folder.  usage: gen.py <site dir>
import json,os,re,shutil,sys
import opencc
A=os.path.dirname(os.path.abspath(__file__))+'/'; OUT=sys.argv[1].rstrip('/')+'/'
tw=opencc.OpenCC('s2twp').convert
t=open(A+'template.html').read()
jp=json.load(open(A+'jp/data.json')); sea=json.load(open(A+'data.json'))
def must(s,a,b):
    assert a in s,'missing: '+a[:60]; return s.replace(a,b)
# ---------- shared: asset paths, head ----------
for a,b in (("dir:'jp/'","dir:'/assets/cut/jp/'"),("dir:''","dir:'/assets/cut/sea/'"),('src="jp/v/','src="/assets/cut/jp/v/'),('src="left/','src="/assets/cut/left/'),('srcset="wide-m.webp"','srcset="/assets/cut/wide-m.webp"'),('src="wide.webp"','src="/assets/cut/wide.webp"')): t=must(t,a,b)
LD={"@context":"https://schema.org","@type":"SoftwareApplication","name":"SiftCut","applicationCategory":"MultimediaApplication","operatingSystem":"macOS, Linux","license":"https://www.gnu.org/licenses/agpl-3.0.html","isAccessibleForFree":True,"offers":{"@type":"Offer","price":"0","priceCurrency":"USD"},"url":"https://www.siftcut.app/","codeRepository":"https://github.com/ouyowu/siftcut","description":"Open-source command-line tool that turns a folder of video clips into an editable rough-cut timeline for DaVinci Resolve and Final Cut Pro, and keeps a rejects timeline with the reason for every clip left out."}
def head(lang,title,desc,path,og):
    u='https://www.siftcut.app'
    return f'''<link rel="canonical" href="{u}{path}">
<link rel="alternate" hreflang="en" href="{u}/">
<link rel="alternate" hreflang="zh-Hant-TW" href="{u}/zh-tw/">
<link rel="alternate" hreflang="x-default" href="{u}/">
<meta property="og:type" content="website">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{u}{path}">
<meta property="og:image" content="{u}/assets/{og}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#232527">
<script type="application/ld+json">{json.dumps(LD,ensure_ascii=False)}</script>
<style>'''
def page(s,data,lang,path,og,other_href,other_label,other_lang):
    title=re.search('<title>(.*?)</title>',s).group(1); desc=re.search('name="description" content="(.*?)"',s).group(1)
    s=s.replace('<style>',head(lang,title,desc,path,og),1)
    s=must(s,'<a href="#install">'+('Install' if lang=='en' else '安裝方式')+'</a></nav>','<a href="#install">'+('Install' if lang=='en' else '安裝方式')+f'</a><a href="{other_href}" hreflang="{other_lang}" lang="{other_lang}">{other_label}</a></nav>')
    s=must(s,'nav a:not(:last-child){display:none}','nav a:not(:last-child){display:none}nav{gap:0}')
    return s.replace('/*DATA*/',json.dumps(data,ensure_ascii=False,separators=(',',':')))
en=page(t,{'jp':jp,'sea':sea},'en','/','og-en.jpg','/zh-tw/','中文','zh-Hant-TW')
# ---------- zh-tw ----------
z=t
TAG={'food':'食物','close':'特寫','medium':'中景','wide':'遠景','crowd':'人群','cafe':'店內','talking':'有人說話','buildings':'建築','performance':'表演','dancing':'跳舞','landscape':'風景','temple':'寺廟','animals':'動物'}
def jpzh(r):
    r=r.rstrip('.'); o='';
    if r.startswith('Opens a moment of the shoot: '): o='新的一段開場：'; r=r[len('Opens a moment of the shoot: '):]
    a,q=r.split('; quality '); return o+'、'.join(TAG[x] for x in a.split(', '))+'；畫質分數 '+q
jz=json.loads(json.dumps(jp))
for s in jz['s']: s[5]=jpzh(s[5]) if s[5] else ''
plan=json.load(open(os.path.expanduser('~/Movies/siftcut-tests/home/projects/underwater-c2a6fbe4/cut_plan.json')))
sz=json.loads(json.dumps(sea))
strip=lambda r:re.sub(r'\s*(Slow (pull out|push in)\.|Dissolves in\.|Hard cut\.)','',r).strip()
def fix(x):
    # OpenCC turns 游 (to swim) into 遊 and keeps mainland 酒店; the colons were half-width.
    x=re.sub(r'遊(?![客戲覽樂])','游',x).replace('旅游','旅遊').replace('酒店','飯店').replace(':','：')
    return x
assert len(plan['segments'])==len(sz['s'])
for s,p in zip(sz['s'],plan['segments']):
    s[4]='開場' if s[4]=='Opening' else fix(tw(p.get('section') or '開場')); s[5]=fix(tw(strip(p['reason']))) if s[5] else ''
DROP={'Camera on its side, the whole clip is unusable':'相機側倒了，整段不能用','Upside down or sideways, the whole clip is unusable':'上下顛倒或整個拍歪，整段不能用','The camera never stops swinging':'鏡頭晃個不停','Only rubble, and dark':'只有碎石，畫面又暗','Usable, not chosen for this cut':'畫面可用，只是這版粗剪沒排進去','':''}
for c in sz['c']: c[4]=DROP[c[4]]
Z=[('<html lang="en">','<html lang="zh-Hant-TW">'),
('<title>SiftCut: a rough cut from hundreds of clips, on your own computer</title>','<title>SiftCut：幾百支素材整理成粗剪，全程在你自己的電腦上</title>'),
('content="SiftCut turns a folder of travel footage into an editable timeline for DaVinci Resolve or Final Cut Pro, with a written reason for every shot. Free, open source, runs on your computer."','content="SiftCut 把一整個旅行素材資料夾整理成 DaVinci Resolve 或 Final Cut Pro 可繼續剪的時間軸，每個鏡頭都寫明入選理由。免費、開源，在你自己的電腦上執行。"'),
('>What it leaves out</a>','>沒選上的鏡頭</a>'),('>What you get</a>','>輸出檔案</a>'),('>Tested on</a>','>實測紀錄</a>'),('<a href="#install">Install</a>','<a href="#install">安裝方式</a>'),
('<h1>Hundreds of clips in. A&nbsp;rough cut you can keep editing.</h1>','<h1>幾百支素材，整理成一條能繼續剪的粗剪時間軸。</h1>'),
('Point SiftCut at your footage folder. It picks the shots, builds the timeline for DaVinci Resolve or Final Cut Pro, and writes down why each shot is there.','把素材資料夾交給 SiftCut。它會挑出鏡頭、排好 DaVinci Resolve 或 Final Cut Pro 的時間軸，並寫下每個鏡頭入選的理由。'),
('>Get it on GitHub</a><small>Free, open source, run from a terminal. Made on a Mac; Linux partly tested</small>','>前往 GitHub</a><small>免費開源，在終端機裡執行。在 Mac 上開發，Linux 只測過一部分</small>'),
('Dimmed clips were left out of the cut. Pick one to see why.','變暗的素材這次沒選進來，點一下就能看原因。'),
('aria-label="Example cuts"','aria-label="示範粗剪"'),('>Japan, 60 seconds to a song</button>','>日本，配一首歌剪成 60 秒</button>'),('>Underwater, 8 minutes</button>','>水下，8 分鐘</button>'),
('alt="A golden shop sign on a Dotonbori street at dusk"','alt="傍晚道頓堀街上的金色招牌"'),('<p>Person in frame, hidden on this page</p>','<p>畫面有人入鏡，本頁不顯示</p>'),
('aria-label="Play the cut"','aria-label="播放粗剪"'),('<p id="reason">Cafe, wide</p>','<p id="reason"></p>'),
('aria-label="Playhead. Left and right arrows move one shot."','aria-label="播放磁頭。按左右方向鍵切換上一個或下一個鏡頭。"'),
('<p class="cap">Two real cuts: 50 clips from Japan cut to a song in 24 shots, and 63 underwater clips cut to 50 shots with a written reason for each.</p>','<p class="cap">兩條真的剪出來的粗剪：日本 50 支素材配一首歌剪成 24 個鏡頭；水下 63 支素材剪成 50 個鏡頭，每個都寫了入選理由。</p>'),
('<h2>It tells you what it left out, and why.</h2>','<h2>沒選上的畫面，它也會告訴你原因。</h2>'),('From the underwater shoot: three of the clips that never made the cut.','水下那次拍攝裡，三支沒進粗剪的素材。'),
('alt="A sea horizon standing vertically because the camera was on its side"','alt="相機側倒了，海平面整條變成直的"'),('<figcaption>Camera on its side, the whole clip is unusable<','<figcaption>相機側倒了，整段不能用<'),
('alt="A tilted, pink-tinted view of the water\'s surface"','alt="傾斜且偏粉紅色的水面畫面"'),('<figcaption>Upside down or sideways, the whole clip is unusable<','<figcaption>上下顛倒或整個拍歪，整段不能用<'),
('alt="A single striped fish in blurred blue water"','alt="模糊藍水中游過的一條條紋魚"'),('<figcaption>The camera never stops swinging<','<figcaption>鏡頭晃個不停<'),
('Everything that stayed out sits on its own <code>rejects</code> timeline, in shooting order, each piece with its reason as a marker. If the cut missed something, copy it into your timeline. Your originals are never moved, changed or re-encoded.','所有沒選進來的片段，都照拍攝順序排在另一條 <code>rejects</code> 時間軸上，每一段都有標記寫明原因。覺得漏了哪個鏡頭，從這裡複製回你的時間軸就好。原始檔不會被搬動、修改或重新編碼。'),
('<h2>You get a timeline, not a finished video.</h2><p>Every clip links to your original file. Trim it, reorder it, grade it, throw half of it away. SiftCut does the first pass and stops there.</p>','<h2>交給你的是一條時間軸，不是封死的成品。</h2><p>時間軸上每一段都連回你的原始檔。要修進出點、調順序、調色，還是直接砍掉一半都隨你。SiftCut 只做第一輪，做到這裡為止。</p>'),
('<span>DaVinci Resolve and Final Cut Pro</span>','<span>給 DaVinci Resolve 與 Final Cut Pro</span>'),('<span>Premiere Pro. Not opened in Premiere itself yet</span>','<span>給 Premiere Pro。還沒在 Premiere 裡實際開過</span>'),('<span>Anything that reads OpenTimelineIO</span>','<span>任何支援 OpenTimelineIO 的剪輯工具</span>'),('<span>The reasons as coloured markers for Resolve, which reads none from the FCPXML</span>','<span>選片理由的彩色標記，給 Resolve 用（它不讀 FCPXML 裡的標記）</span>'),('<span>Everything left out, with the reason</span>','<span>所有沒選上的素材，每段都附原因</span>'),('<span>A low-quality preview, to watch the cut before you open your editor</span>','<span>低畫質預覽片，還沒開剪輯軟體就能先看一遍</span>'),('<span>Every choice in writing, and the cuts to listen to first</span>','<span>每個取捨都寫成文字，並標出建議先聽一遍的剪接點</span>'),
('alt="A golden statue and fried-skewer signs over a restaurant front in Osaka"','alt="大阪一家餐廳門口的金色雕像與炸串招牌"'),('<h2>Your footage stays on your computer.</h2>','<h2>素材就留在你自己的電腦裡。</h2>'),
('Transcribing speech, tagging shots, finding the subject and mapping the beat all run locally. The models download once, from huggingface.co (the voice detector from GitHub), about 250 MB for a montage. There is no account.','把說話內容轉成逐字稿、幫鏡頭打標籤、找畫面主體、抓音樂節拍，全都在本機執行。模型只需下載一次，來源是 huggingface.co（人聲偵測模型來自 GitHub），配樂混剪大約 250 MB。不需要註冊帳號。'),
('If you let your own AI client direct the cut, it reads transcripts and contact sheets (small grids of stills), so those go to the AI service you chose. Your original files do not; a client that can watch video may also open the small review copies. Cut by rules and nothing is sent at all.','如果你讓自己的 AI 用戶端來當導演，它會讀逐字稿與縮圖表（小張靜態畫面排成的格子），這些會送到你所選的 AI 服務。原始檔不會送出；能看影片的 AI 用戶端還可能打開小尺寸的預覽副本。單純照規則剪的話，不會送出任何資料。'),
('<h2>What has been tried, and what hasn’t.</h2><p>SiftCut is early. These are the maintainer’s own shoots.</p>','<h2>哪些測過了，哪些還沒。</h2><p>SiftCut 還在早期階段，底下都是作者拿自己拍的素材實測的結果。</p>'),
('A 200-clip Japan trip, 84 minutes and 45 GB, came in with cuts, dissolves and song in place. 38 of 38 markers, and 164 of 164 on the rejects.','一趟日本行的 200 支素材、84 分鐘、45 GB，匯進去後剪輯點、疊化與配樂都對得上；主時間軸 38/38 個標記，rejects 時間軸 164/164 個標記都對上。'),
('<th>Speed</th><td>50 4K clips, 16.5 minutes in all, from scan to export in 5 min 42 s on an Apple M5 Pro.</td>','<th>速度</th><td>50 支 4K 素材、總長 16.5 分鐘，在 Apple M5 Pro 上從掃描到匯出 5 分 42 秒。</td>'),
('Imports. Clip positions, dissolves and markers match. Colour has only been checked in part.','能匯入。片段位置、疊化與標記都對得上，色彩只檢查了一部分。'),('Not tried yet. If you do, tell us how it went.','還沒測過。如果你試了，歡迎回報結果。'),
('<th>The two cuts on this page</th><td>Exported, not yet opened in an editor or watched from start to end.</td>','<th>這一頁上的兩條粗剪</th><td>已經匯出，但還沒在剪輯軟體裡打開過，也還沒從頭看到尾。</td>'),
('<h2>Three lines to install, one to cut.</h2><p>You need a terminal. There is no Mac app, and SiftCut is not on the npm registry: the second line installs a built package from the release page, tried so far only on macOS. whisper-cpp is only for speech. To run it from source instead, see the <a href="https://github.com/ouyowu/siftcut#install">README</a>.</p>','<h2>三行安裝，一行開剪。</h2><p>需要用終端機。目前沒有 Mac App，也沒有上 npm registry：第二行裝的是發布頁上打包好的套件，目前只在 macOS 上裝過。whisper-cpp 只有要處理說話內容時才用得到。想從原始碼執行，請看 <a href="https://github.com/ouyowu/siftcut/blob/main/README.zh-TW.md#安裝">README</a>。</p>'),
('id="copy">Copy</button>','id="copy">複製</button>'),('<h2>Try it on the trip you never got round to editing.</h2><a class="btn" href="https://github.com/ouyowu/siftcut">Get it on GitHub</a>','<h2>拿那趟一直沒剪的旅行素材來試試看。</h2><a class="btn" href="https://github.com/ouyowu/siftcut">前往 GitHub</a>'),
('<span>SiftCut, AGPL-3.0-or-later</span>','<span>SiftCut，AGPL-3.0-or-later 授權</span>'),('>Documentation</a>','>使用說明</a>'),('<a href="/compare/">How it compares</a>','<a href="/zh-tw/compare/">和其他工具的比較</a>'),('>Report a problem</a>','>回報問題</a>'),
('<a href="/compare/gling-eddie-ai-alternative/">Gling and Eddie AI</a>','<a href="/compare/gling-eddie-ai-alternative/" hreflang="en">和 Gling、Eddie AI 比（英文）</a>'),('<a href="/guides/travel-footage-to-music/">Travel footage to music</a>','<a href="/guides/travel-footage-to-music/" hreflang="en">旅行素材配音樂（英文）</a>'),('<a href="/guides/resolve-fcpxml-ai-rough-cut/">Resolve with an AI client</a>','<a href="/guides/resolve-fcpxml-ai-rough-cut/" hreflang="en">用 AI 剪進 Resolve（英文）</a>'),
# script strings
("head:'50 clips, 21 minutes, 11.5 GB',used:'19 used'","head:'50 支素材，21 分鐘，11.5 GB',used:'用到 19 支'"),("head:'63 clips, 66 minutes, 20.2 GB',used:'35 used'","head:'63 支素材，66 分鐘，20.2 GB',used:'用到 35 支'"),
("cap:'A real cut: 50 clips from a trip to Japan, cut to one minute of a song in 24 shots. No AI service was involved. SiftCut tagged the shots locally, left out the shaky and dark stretches, and put each cut on a beat. The note under the picture is the tag and quality score it worked from.'","cap:'這條時間軸是真的剪出來的：一趟日本行的 50 支素材，配一首歌剪成 1 分鐘、24 個鏡頭。過程沒有用到任何 AI 服務。SiftCut 在本機幫鏡頭打標籤，排除晃動和太暗的部分，讓每個剪輯點都落在拍點上。畫面下方的說明，就是它依據的標籤和畫質分數。'"),
("out:'Not picked. Other shots fitted the song better'","out:'沒選上，其他鏡頭更合這首歌'"),
("cap:'A real cut: 50 shots, 8 minutes 19 seconds, five chapters. SiftCut measured the footage, set the cut points and exported the timeline. An AI client (Claude, over MCP) chose the shots from contact sheets and wrote the reasons, translated here from Chinese. Playback shows about three seconds of each shot.'","cap:'這條時間軸是真的剪出來的：50 個鏡頭、8 分 19 秒、五個章節。SiftCut 負責分析素材、抓出剪輯點並匯出時間軸；AI 用戶端（透過 MCP 接 Claude）看縮圖表挑鏡頭並寫下入選理由。這裡預覽時，每個鏡頭大約播三秒。'"),
("out:'Only its speech was judged, and none of it was used'","out:'這段只看了說話內容，最後都沒採用'"),
("'24 shots, one bar of the song each'","'24 個鏡頭，每個一小節'"),("'Song, 96 BPM. Camera sound muted'","'配樂，96 BPM。現場音已靜音'"),("`Song ${i}, a bed under the sound`","`第 ${i} 首歌，襯在現場音底下`"),
("`Clip ${i+1}, ${c[2]?'used':'left out'}`","`第 ${i+1} 支素材，${c[2]?'已選用':'未選用'}`"),
("const why=s[5]?s[5][0].toUpperCase()+s[5].slice(1).replace(/\\.$/,''):'A shot with someone in it'","const why=s[5]||'有人入鏡的鏡頭'"),("$('reason').textContent=hid&&!C.real?'A shot with someone in it':why","$('reason').textContent=hid&&!C.real?'有人入鏡的鏡頭':why"),
("`${D.c[s[0]-1][0]}, from ${mt(s[3])}`","`${D.c[s[0]-1][0]}，自 ${mt(s[3])} 起`"),("`Shot ${i+1} of ${N()}`","`第 ${i+1} / ${N()} 個鏡頭`"),("`Shot ${i+1}, ${hid?'person in frame':s[5]}`","`第 ${i+1} 個鏡頭，${hid?'畫面有人入鏡':s[5]}`"),
("on?'Pause':'Play the cut'","on?'暫停':'播放粗剪'"),("hits.length?`Used in shot${hits.length>1?'s':''} ${hits.join(', ')}.`:(c[4]||C.out)+'.'","hits.length?`用在第 ${hits.join('、')} 個鏡頭。`:(c[4]||C.out)+'。'"),
("$('copy').textContent='Copied'","$('copy').textContent='已複製'"),("$('copy').textContent='Select and copy'","$('copy').textContent='請手動選取複製'"),("setTimeout(()=>$('copy').textContent='Copy',1800)","setTimeout(()=>$('copy').textContent='複製',1800)"),
("--sans:-apple-system,BlinkMacSystemFont,\"SF Pro Display\",\"Segoe UI\",system-ui,sans-serif","--sans:-apple-system,BlinkMacSystemFont,\"PingFang TC\",\"Noto Sans TC\",\"Microsoft JhengHei\",system-ui,sans-serif"),
("h1{font-size:clamp(38px,4.1vw,60px);line-height:1.02;letter-spacing:-.035em","h1{font-size:clamp(34px,3.7vw,54px);line-height:1.14;letter-spacing:-.01em"),("h2{font-size:clamp(30px,3.3vw,48px);line-height:1.06;letter-spacing:-.03em","h2{font-size:clamp(28px,3vw,44px);line-height:1.2;letter-spacing:-.005em")]
for a,b in Z: z=must(z,a,b)
left=re.findall(r'>([A-Za-z][A-Za-z ,.\'’:;-]{12,})<',re.sub(r'<(script|style|pre)[\s\S]*?</\1>','',z))
if left: print('UNTRANSLATED:',left)
zh=page(z,{'jp':jz,'sea':sz},'zh','/zh-tw/','og-zh-tw.jpg','/','English','en')
os.makedirs(OUT+'zh-tw',exist_ok=True); open(OUT+'index.html','w').write(en); open(OUT+'zh-tw/index.html','w').write(zh)
C=OUT+'assets/cut/'; shutil.rmtree(C,ignore_errors=True)
for d in ('jp/v','sea/v','left'): os.makedirs(C+d)
for f in ('jp/bin.webp','jp/cuts.webp','wide.webp','wide-m.webp'): shutil.copy(A+f,C+f)
for f in ('bin.webp','cuts.webp'): shutil.copy(A+f,C+'sea/'+f)
for f in os.listdir(A+'jp/v'): shutil.copy(A+'jp/v/'+f,C+'jp/v/'+f)
for f in os.listdir(A+'v'): shutil.copy(A+'v/'+f,C+'sea/v/'+f)
for f in os.listdir(A+'left'): shutil.copy(A+'left/'+f,C+'left/'+f)
os.makedirs(OUT+'compare',exist_ok=True); shutil.copy(A+'compare.html',OUT+'compare/index.html')
os.makedirs(OUT+'zh-tw/compare',exist_ok=True); shutil.copy(A+'compare.zh-tw.html',OUT+'zh-tw/compare/index.html')
for f,p in (('article-gling-eddie-ai.html','compare/gling-eddie-ai-alternative'),('article-travel-footage-to-music.html','guides/travel-footage-to-music'),('article-resolve-ai-rough-cut.html','guides/resolve-fcpxml-ai-rough-cut')):  # English articles
    os.makedirs(OUT+p,exist_ok=True); shutil.copy(A+f,OUT+p+'/index.html')
print('ok',len(en),len(zh))
