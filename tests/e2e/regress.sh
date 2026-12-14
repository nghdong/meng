# Test end-to-end chạy ẩn hoàn toàn: extension thật trong Chromium, mọi API trỏ về mock-server, không dùng key thật.
# Chạy: bash tests/e2e/regress.sh   (cần Node, agent-browser, openssl; mất khoảng 3 phút)
. "$(dirname "$0")/lib.sh"
rm -rf "$PROFILE"
[ -f "$WORK/key.pem" ] || openssl req -x509 -newkey rsa:2048 -nodes -keyout "$WORK/key.pem" -out "$WORK/cert.pem" -days 30 -subj /CN=mock 2>/dev/null
node "$EXT/tests/manual/mock-server.mjs" "$WORK/key.pem" "$WORK/cert.pem" & MOCK=$!
trap 'agent-browser close >/dev/null 2>&1; kill $MOCK 2>/dev/null' EXIT
sleep 1
curl -s -X POST http://127.0.0.1:8770/__reset >/dev/null; curl -s http://127.0.0.1:8770/__change >/dev/null
pass=0; fail=0
ok() { if eval "$2"; then pass=$((pass+1)); echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1 :: $3"; fi; }
apicount() { curl -s http://127.0.0.1:8770/__log | python3 -c "import json,sys; print(len(json.load(sys.stdin)))"; }
reset() { curl -s -X POST http://127.0.0.1:8770/__reset >/dev/null; }
rows() { panel "(async()=>{const m=await import('../lib/db.js');return (await m.listLookups()).length})()"; }
A=http://127.0.0.1:8770/article.html
restart "$A?utm_source=x#top" >/dev/null
ok headless "ps -axo command | grep 'Chrome for Testing' | grep -v -E 'grep|--type=|crashpad' | grep -q -- --headless=new"
agent-browser open "chrome-extension://$ID/src/pages/options.html" >/dev/null
agent-browser eval '(async()=>{await chrome.storage.local.set({apiKey:"test-mock-key"});return 1})()' >/dev/null
B=$(agent-browser eval '(async()=>(await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick)()'); ok "bấm icon mở panel (panel behavior)" '[ "$B" = true ]' "$B"
agent-browser open "$A?utm_source=x#top" >/dev/null; sleep 1; front article.html
BEFORE=$(agent-browser eval 'document.body.innerHTML.length')
tra2 p1 bank 1.4; H=$(hl); ok "tra từ → gạch chân" 'echo "$H" | grep -q "meng-looked\":\[\"bank\"\]"' "$H"
ok "gọi đủ 3 API lần đầu" '[ "$(apicount)" = 3 ]' "$(log_count)"
tra2 p2 "national bank" 1.2; tra2 p2 "bank" 1.2; tra2 p2 "The national bank raised its rates. Many banks followed" 1.2; clearsel
H=$(hl); ok "chồng lấn: vùng độc lập + dấu đoạn" 'echo "$H" | grep -q "national bank" && echo "$H" | grep -q "meng-para\":\[\"d\"\]"' "$H"
AFTER=$(agent-browser eval 'document.body.innerHTML.replace(/<meng-root[\s\S]*?<\/meng-root>/,"").length'); ok "DOM trang không đổi" '[ "$BEFORE" = "$AFTER" ]' "$BEFORE $AFTER"
sel_end() { clearsel; agent-browser eval "(()=>{const t=document.getElementById('p1').firstChild,r=document.createRange(),n=t.length;r.setStart(t,n-$1);r.setEnd(t,n-$2);getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return 1})()" >/dev/null; sleep .3; agent-browser snapshot -i 2>&1 | grep -c 'button "M"'; }
ok "bôi riêng dấu câu: không hiện nút M" '[ "$(sel_end 1 0)" = 0 ]' "có nút M"
ok "bôi từ: có nút M" '[ "$(sel_end 7 1)" = 1 ]' "không có nút M"
Q="The national bank raised"
tra2 p2 "The national bank raised its rates. Many banks followed" 1; T=$(meng_text); ok "popup dịch đoạn: có bản dịch, không lặp câu" 'echo "$T" | grep -q "Bản dịch giả lập" && ! echo "$T" | grep -q "$Q"' "$T"
clearsel; read l t r b <<<"$(rect p2 followed)"; agent-browser mouse move $((r-2)) $(( (t+b)/2 )) >/dev/null; sleep .6
T=$(meng_text); ok "hover dấu đoạn: nhãn + bản dịch, không lặp câu" 'echo "$T" | grep -q "BẢN DỊCH ĐÃ LƯU" && echo "$T" | grep -q "Bản dịch giả lập" && ! echo "$T" | grep -q "$Q"' "$T"
agent-browser mouse move 5 5 >/dev/null; sleep .6
reset
hover_at p2 bank .6; T=$(meng_text); ok "hover vùng nhỏ nhất + Cũng nằm trong" 'echo "$T" | grep -q "StaticText \"bank\"" && echo "$T" | grep -q "national bank" && echo "$T" | grep -c "Cũng nằm trong" | grep -q 2' "$T"
ok "hover không gọi API" '[ "$(apicount)" = 0 ]' "$(log_count)"
agent-browser mouse move 5 5 >/dev/null; sleep .6
open_panel p1 bank
ok "panel thật mở từ Chi tiết" 'panel "1" | grep -q 1'
T=$(ptext); ok "panel: mục bank đếm + nghĩa" 'echo "$T" | grep -q "bờ sông · đã tra" && echo "$T" | grep -q "ngân hàng · đã tra" && echo "$T" | grep -q "chỗ khác · chưa tra"' "$T"
agent-browser mouse move 5 5 >/dev/null; sleep .6
agent-browser reload >/dev/null; sleep 1.5; H=$(hl); ok "reload còn đánh dấu" 'echo "$H" | grep -q "national bank"' "$H"
reset; hover_at p1 bank .6; T=$(meng_text); ok "hover sau reload, không API" 'echo "$T" | grep -q "bờ sông" && [ "$(apicount)" = 0 ]' "$T"
agent-browser mouse move 5 5 >/dev/null; sleep .6
tra2 p1 bank 1; T=$(meng_text); N1=$(rows); ok "trùng hoàn toàn: kết quả cũ, không API, không bản ghi" 'echo "$T" | grep -q "Tra lại" && [ "$(apicount)" = 0 ] && [ "$N1" = 4 ]' "$T $N1"
click_text 'Tra lại'; sleep 1.2; ok "Tra lại gọi API, thêm bản ghi" '[ "$(apicount)" = 3 ] && [ "$(rows)" = 5 ]' "$(log_count)"; clearsel
SEQ=""; panel "document.querySelector('.item .word').click()" >/dev/null; sleep .3; panel "document.querySelector('.item.open-item')?1:document.querySelector('.item .word').click()" >/dev/null; sleep .3
for i in 1 2 3 4 5 6 7; do panel "document.querySelector('.item .nav[title=\"Chỗ sau\"]').click()" >/dev/null; sleep .3; SEQ="$SEQ $(agent-browser eval '(()=>{const r=[...CSS.highlights.get("meng-current")][0];return r.startContainer.parentElement.tagName})()' | tr -d '"')"; done
ok "↓ theo thứ tự trang, quay vòng, bỏ chữ ẩn" '[ "$SEQ" = " H1 P P P A P H1" ]' "$SEQ"
F=$(agent-browser eval 'new Promise(r=>setTimeout(()=>r(CSS.highlights.has("meng-flash")),1300))'); ok "nhấp nháy tự tắt" '[ "$F" = false ]' "$F"
C1=$(panel "document.querySelector('.count').innerText"); agent-browser eval 'document.getElementById("more").click();1' >/dev/null; sleep 1.3; C2=$(panel "document.querySelector('.count').innerText"); ok "số đếm theo lazy load" '[ "$C1" != "$C2" ]' "$C1 $C2"
agent-browser eval 'scrollTo(0,0);1' >/dev/null
pclick .page-bar\ button "Ẩn đánh dấu trang này" .8; H=$(hl); N=$(rows); ok "ẩn: không đánh dấu, dữ liệu còn" '[ "$H" = "\"{}\"" ] && [ "$N" = 5 ]' "$H $N"
hover_at p1 bank .6; ok "ẩn: không hover" '! meng_text | grep -q "Chi tiết"' "$(meng_text)"
reset; tra2 p5 waits 1.2; ok "ẩn: tra vẫn lưu, không gạch" '[ "$(rows)" = 6 ] && [ "$(hl)" = "\"{}\"" ]'; clearsel
pclick .page-bar\ button "Hiện lại" 1.2; H=$(hl); ok "hiện lại đủ" 'echo "$H" | grep -q waits' "$H"
pclick .page-bar\ button "Ẩn cả website" 1; H=$(hl); ok "ẩn cả website" '[ "$H" = "\"{}\"" ]' "$H"
agent-browser open "http://127.0.0.1:8770/spa/a" >/dev/null; sleep 1; H=$(hl); ok "website: trang khác cũng ẩn" '[ "$H" = "\"{}\"" ]' "$H"
agent-browser open "chrome-extension://$ID/src/pages/options.html" >/dev/null; sleep .5
L=$(agent-browser eval 'document.getElementById("hosts").innerText'); ok "Options liệt kê ignore" 'echo "$L" | grep -q 127.0.0.1' "$L"
agent-browser eval '(async()=>{document.querySelector("#hosts button").click();await new Promise(r=>setTimeout(r,300));document.getElementById("underlineAll").click();document.getElementById("save").click();await new Promise(r=>setTimeout(r,300));return 1})()' >/dev/null
agent-browser open "$A" >/dev/null; sleep 1.5; H=$(hl); ok "underlineAll + bỏ ignore" 'echo "$H" | grep -q "meng-open" && echo "$H" | grep -q "meng-looked"' "$H"
reset; hover_at p5 bank .6; T=$(meng_text); ok "hover chỗ chưa tra: từ điển + nút Claude, không API" 'echo "$T" | grep -q "Hỏi Claude" && [ "$(apicount)" = 0 ]' "$T"
click_text 'Hỏi Claude'; sleep 1.2; L=$(log_count); ok "Hỏi Claude: chỉ gọi Claude, bản ghi mới" 'echo "$L" | grep -q "^1 " && [ "$(rows)" = 7 ]' "$L $(rows)"; clearsel
reset; agent-browser open "$A?v=2&utm_medium=z" >/dev/null; sleep 1; H=$(hl); ok "?v=2 là trang khác" '[ "$H" = "\"{}\"" ]' "$H"
tra2 p1 bank 1; ok "cùng từ cùng câu: dùng lại, có bản ghi mới" '[ "$(apicount)" = 0 ] && [ "$(rows)" = 8 ]' "$(log_count) $(rows)"; clearsel
agent-browser open "http://127.0.0.1:8770/changing.html" >/dev/null; sleep 1; agent-browser eval '[...document.querySelectorAll("p")].forEach((p,i)=>p.id="c"+i);1' >/dev/null
tra2 c0 fragile 1; tra2 c1 stable 1; clearsel; curl -s -X POST http://127.0.0.1:8770/__change >/dev/null; agent-browser reload >/dev/null; sleep 1.5
T=$(ptext); H=$(hl); ok "đổi nội dung: Không còn trên trang" 'echo "$T" | grep -q "fragile" && echo "$T" | grep -q "Không còn trên trang" && echo "$H" | grep -q stable && ! echo "$H" | grep -q fragile' "$T $H"
agent-browser open "http://127.0.0.1:8770/spa/a" >/dev/null; sleep 1; agent-browser eval 'document.querySelector("#m p").id="sp";1' >/dev/null; tra2 sp ephemeral 1; clearsel
agent-browser eval '[...document.querySelectorAll("a")][1].click();1' >/dev/null; sleep 1.2; H1=$(hl); agent-browser eval 'history.back();1' >/dev/null; sleep 1.5; H2=$(hl); ok "SPA đổi URL" '! echo "$H1" | grep -q ephemeral && echo "$H2" | grep -q ephemeral' "$H1 $H2"
icon() { agent-browser snapshot 2>&1 | grep -c 'button "M"'; }
agent-browser eval 'document.querySelector("#m p").id="sp";1' >/dev/null; clearsel; select_text sp ephemeral; I1=$(icon); agent-browser eval 'history.forward();1' >/dev/null; sleep 1; I2=$(icon); agent-browser eval 'history.back();1' >/dev/null; sleep 1; ok "SPA đổi URL: mất selection thì ẩn nút M" '[ "$I1" = 1 ] && [ "$I2" = 0 ]' "$I1 $I2"
agent-browser eval 'document.querySelector("#m p").id="sp";1' >/dev/null; select_text sp ephemeral; I1=$(icon); agent-browser eval 'getSelection().removeAllRanges();1' >/dev/null; sleep .3; I2=$(icon); ok "trang tự xoá selection: ẩn nút M" '[ "$I1" = 1 ] && [ "$I2" = 0 ]' "$I1 $I2"
agent-browser eval 'document.body.insertAdjacentHTML("beforeend","<p id=keep>Stays across routes</p>");1' >/dev/null; select_text keep across; I1=$(icon); agent-browser eval 'history.pushState({},"","/spa/c");history.replaceState({},"","/spa/a");1' >/dev/null; sleep .4; S=$(agent-browser eval 'getSelection().toString()'); I2=$(icon); ok "SPA đổi URL, selection còn: ẩn nút M" '[ "$I1" = 1 ] && [ "$I2" = 0 ] && [ "$S" = "\"across\"" ]' "$I1 $I2 $S"; clearsel
pclick .tabs\ button "Tất cả" .7
agent-browser open "http://127.0.0.1:8770/changing.html" >/dev/null; sleep 1.2
WI="[...document.querySelectorAll('.item')].find(i=>i.querySelector('.word').innerText=='wait')"
panel "$WI.querySelector('.word').click()" >/dev/null; sleep .4
panel "$WI.querySelector('.detail button').click()" >/dev/null; sleep 2.5
T2=$(agent-browser tab list | grep article | head -1 | sed -E 's/.*\[(t[0-9]+)\].*/\1/'); agent-browser tab $T2 >/dev/null; front article.html; Y=$(agent-browser eval 'Math.round(scrollY)'); ok "trang chưa mở: mở rồi cuộn" '[ "$Y" -gt 300 ]' "$Y"
pclick .tabs\ button "Trang này" .6
panel "$WI.querySelector('.word').click()" >/dev/null; sleep .3; N0=$(rows); panel "$WI.querySelector('.detail .link').click()" >/dev/null; sleep 1.2; H=$(hl); ok "xoá hẳn: mất đánh dấu và dữ liệu" '! echo "$H" | grep -q waits && [ "$(rows)" = $((N0-1)) ]' "$H"
pclick .page-bar\ button "Ẩn đánh dấu trang này" .6; pclick .page-bar\ button "Hiện lại" 1; H=$(hl); ok "xoá rồi ẩn/hiện không quay lại" '! echo "$H" | grep -q waits' "$H"
tra2 p6 models 1; click_text 'Bỏ lưu'; sleep 1; H=$(hl); ok "Bỏ lưu mất đánh dấu trong 1 giây" '! echo "$H" | grep -q models' "$H"; clearsel
curl -s -X POST http://127.0.0.1:8770/__fail >/dev/null; tra2 p6 need 1; T=$(meng_text); N=$(rows); curl -s http://127.0.0.1:8770/__fail >/dev/null; ok "Claude lỗi: hiện lỗi, vẫn lưu" 'echo "$T" | grep -q "Lỗi:"' "$T"
reset; tra2 p6 need 1; T=$(meng_text); ok "tra lại chỗ từng lỗi: gọi Claude, bản ghi mới" 'echo "$T" | grep -q "nghĩa của need" && ! echo "$T" | grep -q "Lỗi:" && [ "$(apicount)" = 1 ] && [ "$(rows)" = $((N+1)) ]' "$T $(log_count) $(rows)"
reset; tra2 p6 need 1; T=$(meng_text); ok "đã có kết quả: không tra nữa" 'echo "$T" | grep -q "Tra lại" && echo "$T" | grep -q "nghĩa của need" && [ "$(apicount)" = 0 ] && [ "$(rows)" = $((N+1)) ]' "$T $(log_count) $(rows)"
setkey() { panel "(async()=>{await chrome.storage.local.set({apiKey:'$1'});return 1})()" >/dev/null; }
setkey ""; tra2 p6 Good 1; N=$(rows); tra2 p6 Good 1; T=$(meng_text); ok "chưa có key: nhắc key, không bản ghi trùng" 'echo "$T" | grep -q "Chưa có Claude API key" && [ "$(rows)" = "$N" ]' "$T $(rows)"
setkey test-mock-key; reset; tra2 p6 Good 1; T=$(meng_text); ok "thêm key rồi tra lại: gọi Claude" 'echo "$T" | grep -q "nghĩa của Good" && [ "$(apicount)" = 1 ]' "$T $(log_count)"; clearsel
seltext() { agent-browser eval 'getSelection().toString()' | tr -d '"'; }
snapcase() { clearsel; tra "$2" "$3" 1; S=$(seltext); WANT=$4; ok "$1" '[ "$S" = "$WANT" ]' "$S"; }
clearsel; select_text p7 ternatio; S=$(seltext); ok "chưa bấm M: vùng bôi đen giữ nguyên" '[ "$S" = ternatio ]' "$S"
snapcase "bôi nửa từ → cả từ" p7 ternatio international
snapcase "bôi nửa từ qua hai node" p3 silient resilient
snapcase "bôi đúng từ: giữ nguyên" p7 treaty treaty
snapcase "hai node cách nhau bằng CSS: không dính" p7 About About
snapcase "cả từ trong nav: không dính sang từ bên cạnh" p7 Home Home
panel "(async()=>{const m=await import('../lib/db.js');for(const r of await m.listLookups())if(r.text==='international')await m.deleteLookup(r.id);return 1})()" >/dev/null
reset; clearsel; N=$(rows); tra p7 ternatio 1.2; H=$(hl); ok "tra và gạch chân theo từ đã mở" 'echo "$H" | grep -q "meng-looked\":\[.*\"international\"" && [ "$(rows)" = $((N+1)) ] && [ "$(curl -s http://127.0.0.1:8770/__log | grep -c international)" -ge 1 ]' "$H $(log_count)"
clearsel; panel "chrome.storage.local.set({snapToWord:false})" >/dev/null; sleep .3
snapcase "tắt cài đặt: giữ nguyên phần đã bôi" p7 ternatio ternatio
panel "chrome.storage.local.set({snapToWord:true})" >/dev/null; sleep .3
snapcase "bật lại: mở tới cả từ" p7 ternatio international; clearsel
agent-browser open "chrome-extension://$ID/src/pages/options.html" >/dev/null; sleep .5
O=$(agent-browser eval '(async()=>{const b=document.getElementById("snapToWord");const before=b.checked;b.click();document.getElementById("save").click();await new Promise(r=>setTimeout(r,300));const s=await chrome.storage.local.get("snapToWord");b.click();document.getElementById("save").click();await new Promise(r=>setTimeout(r,300));return [before,s.snapToWord].join()})()' | tr -d '"'); ok "Options: checkbox mặc định bật, lưu được" '[ "$O" = "true,false" ]' "$O"
# Ô nhập liệu. Font monospace nên tính được toạ độ chữ để kéo chuột thật.
F=http://127.0.0.1:8770/form.html
agent-browser open "$F" >/dev/null; sleep 1; front form.html
mcount() { agent-browser snapshot -i 2>&1 | grep -c 'button "M"'; }
drag_field() { read l t w <<<"$(agent-browser eval "(()=>{const a=document.getElementById('$1');a.scrollIntoView({block:'center'});const b=a.getBoundingClientRect(),c=document.createElement('canvas').getContext('2d');c.font=getComputedStyle(a).font;return [b.left,b.top,c.measureText('x').width].join(' ')})()" | tr -d '"')"
  y=$(python3 -c "print(int($t+10))"); x0=$(python3 -c "print(int($l+$2*$w+1))"); x1=$(python3 -c "print(int($l+$3*$w-1))")
  agent-browser mouse move $x0 $y >/dev/null; agent-browser mouse down left >/dev/null; agent-browser mouse move $x1 $y >/dev/null; agent-browser mouse up left >/dev/null; sleep .3; }
fsel() { agent-browser eval "(()=>{const e=document.getElementById('$1');e.focus();e.setSelectionRange($2,$3);return e.selectionEnd})()" >/dev/null; sleep .1; }
fieldsel() { agent-browser eval '(()=>{const e=document.activeElement;return e.value.slice(e.selectionStart,e.selectionEnd)})()' | tr -d '"'; }
reset; drag_field ta 4 6
ok "textarea: kéo chuột thật hiện nút M" '[ "$(mcount)" = 1 ]' "không có nút M"
R=$(agent-browser snapshot -i | grep 'button "M"' | sed -E 's/.*ref=(e[0-9]+).*/\1/'); agent-browser click @$R >/dev/null; sleep 1.2
S=$(fieldsel); ok "textarea: bấm M tự bôi hết từ" '[ "$S" = bank ]' "$S"
T=$(agent-browser snapshot 2>&1); ok "textarea: popup có nghĩa" 'echo "$T" | grep -q "NGHĨA TRONG NGỮ CẢNH" && echo "$T" | grep -q "Đã lưu"' "$T"
L=$(panel "(async()=>{const m=await import('../lib/db.js');const r=(await m.listLookups()).find(x=>x.text==='bank'&&x.pageUrl.includes('form.html'));return JSON.stringify([r.context.sentence,r.context.after,r.selector])})()")
ok "textarea: ngữ cảnh là câu trong ô, không có selector" 'echo "$L" | grep -q "The bank closed early" && echo "$L" | grep -q "Second line" && echo "$L" | grep -q null' "$L"
clearsel; drag_field ta 4 8; agent-browser eval 'const e=document.getElementById("ta");e.setSelectionRange(2,2);1' >/dev/null; sleep .3
ok "textarea: mất vùng chọn thì ẩn nút M" '[ "$(mcount)" = 0 ]' "còn nút M"
clearsel; drag_field one 0 3; ok "input text: hiện nút M" '[ "$(mcount)" = 1 ]' "không có nút M"
clearsel; fsel pw 0 6; agent-browser eval 'document.dispatchEvent(new MouseEvent("mouseup",{bubbles:true,clientX:100,clientY:100}));1' >/dev/null; sleep .3
ok "ô mật khẩu: không hiện nút M" '[ "$(mcount)" = 0 ]' "có nút M"
clearsel; select_text ce river; ok "contenteditable: hiện nút M" '[ "$(mcount)" = 1 ]' "không có nút M"; clearsel
agent-browser open "chrome-extension://$ID/src/pages/history.html" >/dev/null; sleep .5
G=$(agent-browser eval '(async()=>{const {addLookup}=await import("/src/lib/db.js");const add=(ai,sentence,translation)=>addLookup({mode:"word",text:"lightweight",ai,error:"",root:"",dictionary:{translation,senses:[]},context:{url:"https://x.test/a",title:"x",sentence}});await add("","Task tracking is lightweight here.","nhẹ");await add("Nghĩa: nhẹ, gọn nhẹ","Task tracking is lightweight here.","nhẹ");await add("Nghĩa: nhẹ khác","Another lightweight sentence.","nhẹ");location.reload();return 1})()'); sleep .8
G=$(agent-browser eval '(()=>{const c=[...document.querySelectorAll("article.card")].find(x=>x.querySelector(".text").textContent==="lightweight");return [c.querySelector(".count").textContent,c.querySelector(".older-list summary").textContent,c.querySelectorAll(".older").length,c.querySelector(".older .meta").textContent.includes("tra 2 lần ở câu này"),c.querySelector(".older").textContent.includes("nhẹ, gọn nhẹ")].join("|")})()' | tr -d '"'); ok "lịch sử: cùng câu tính một lần, hiện bản đầy đủ" '[ "$G" = "2 lần|1 lần tra trước|1|true|true" ]' "$G"
C=$(agent-browser eval 'window.confirm=()=>false;document.getElementById("deleteAll").click();document.getElementById("list").children.length'); sleep .3
D=$(agent-browser eval 'window.confirm=()=>true;document.getElementById("deleteAll").click();new Promise(r=>setTimeout(()=>r(document.getElementById("list").children.length),500))'); ok "xoá tất cả cần xác nhận" '[ "$C" -gt 0 ] && [ "$D" = 0 ]' "$C $D"
ERR=$(agent-browser errors 2>&1 | grep -v -E 'No page errors|^$' | head -5); echo "page errors: ${ERR:-không có}"
echo "=== PASS=$pass FAIL=$fail"
[ "$fail" = 0 ]
