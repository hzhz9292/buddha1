const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const state = {
  me: null,
  deviceType: localStorage.getItem('bc_device') || '',
  activeTab: 'login',
  chats: [],
  activeChatId: null,
  activeChatUser: null,
  socket: null,
  pollTimer: null,
  messageCursor: 0,
  sending: false,
  swReg: null,
  vapidKey: null,
  pc: null,
  localStream: null,
  currentPeerUserId: null,
  pendingOffer: null
};

function show(id){ $$('.screen').forEach(x=>x.classList.add('hidden')); $('#'+id).classList.remove('hidden'); }
function showAuthError(msg){ const el=$('#authError'); if(!msg){el.classList.add('hidden'); el.textContent='';} else {el.textContent=msg; el.classList.remove('hidden');} }
function initials(name='?'){ return (name[0]||'?').toUpperCase(); }
function fmtTime(ts){ try{return new Date(ts).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});}catch{return '';} }
function esc(s=''){ return String(s).replace(/[&<>'"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }

async function api(url, opts={}){
  const res = await fetch(url, { credentials:'include', ...opts, headers: { ...(opts.body instanceof FormData ? {} : {'Content-Type':'application/json'}), ...(opts.headers||{}) } });
  let data = {};
  try { data = await res.json(); } catch {}
  if(!res.ok || data.ok===false) throw new Error(data.error || 'Ошибка');
  return data;
}

function renderAuth(){
  $('#loginTab').classList.toggle('active', state.activeTab==='login');
  $('#registerTab').classList.toggle('active', state.activeTab==='register');
  $('#loginForm').classList.toggle('hidden', state.activeTab!=='login');
  $('#registerForm').classList.toggle('hidden', state.activeTab!=='register');
}

function setInstallContent(){
  if(state.deviceType === 'iphone'){
    $('#installTitle').textContent = 'iPhone';
    $('#installLead').textContent = 'Сначала добавь Buddha Chat на экран «Домой», затем включи уведомления.';
    $('#installSteps').innerHTML = '<ol><li>Открой сайт в Safari.</li><li>Нажми «Поделиться».</li><li>Выбери «На экран Домой».</li><li>Открой Buddha Chat с экрана «Домой».</li><li>Разреши уведомления кнопкой ниже.</li></ol>';
  } else {
    $('#installTitle').textContent = 'Android';
    $('#installLead').textContent = 'Установи Buddha Chat и разреши уведомления.';
    $('#installSteps').innerHTML = '<ol><li>Открой сайт в Chrome.</li><li>Добавь на главный экран / установи приложение.</li><li>Запусти Buddha Chat.</li><li>Разреши уведомления кнопкой ниже.</li></ol>';
  }
}

async function registerSw(){
  if(!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  state.swReg = reg;
  return reg;
}
function b64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

async function enableNotifications(){
  if(!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)){
    alert('Push-уведомления на этом устройстве недоступны.'); return;
  }
  const reg = state.swReg || await registerSw();
  let permission = Notification.permission;
  if(permission !== 'granted') permission = await Notification.requestPermission();
  if(permission !== 'granted') { alert('Уведомления не разрешены'); return; }
  const key = await api('/api/push/public-key');
  state.vapidKey = key.publicKey;
  let sub = await reg.pushManager.getSubscription();
  if(!sub){
    sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey: b64ToUint8Array(state.vapidKey) });
  }
  if(state.me){
    await api('/api/push/subscribe', { method:'POST', body: JSON.stringify({ subscription: sub, device: state.deviceType }) });
    $('#testPushBtn').classList.remove('hidden');
  }
  alert('Уведомления включены.');
}
async function syncPushAfterAuth(){
  if(Notification.permission !== 'granted') return;
  try{
    const reg = state.swReg || await registerSw();
    const key = await api('/api/push/public-key');
    state.vapidKey = key.publicKey;
    let sub = await reg.pushManager.getSubscription();
    if(!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey: b64ToUint8Array(state.vapidKey) });
    await api('/api/push/subscribe', { method:'POST', body: JSON.stringify({ subscription: sub, device: state.deviceType }) });
    $('#testPushBtn').classList.remove('hidden');
  }catch(e){ console.warn(e); }
}

function bind(){
  $$('[data-device]').forEach(btn => btn.onclick = ()=>{ state.deviceType = btn.dataset.device; localStorage.setItem('bc_device', state.deviceType); setInstallContent(); show('installScreen'); });
  $('#enableNotifications').onclick = enableNotifications;
  $('#installContinue').onclick = ()=>{ show('authScreen'); renderAuth(); };
  $('#loginTab').onclick = ()=>{ state.activeTab='login'; renderAuth(); };
  $('#registerTab').onclick = ()=>{ state.activeTab='register'; renderAuth(); };
  $('#loginForm').onsubmit = login;
  $('#registerForm').onsubmit = register;
  $('#logoutBtn').onclick = logout;
  $('#searchInput').oninput = searchUsers;
  $('#backToChats').onclick = ()=> $('#chatPane').classList.remove('open');
  $('#messageForm').onsubmit = sendMessage;
  $('#messageInput').addEventListener('keydown', e=>{ if(e.key==='Enter' && !e.shiftKey){ e.preventDefault(); sendMessage(e); } });
  $('#fileInput').onchange = ()=>{
    const file = $('#fileInput').files[0];
    const chip = $('#fileName');
    if(file){ chip.textContent = file.name; chip.classList.remove('hidden'); }
    else { chip.classList.add('hidden'); chip.textContent = ''; }
  };
  $('#testPushBtn').onclick = async ()=>{ await api('/api/push/test', { method:'POST' }); alert('Тестовый push отправлен'); };
  $('#callBtn').onclick = startOutgoingCall;
  $('#closeCallOverlay').onclick = endCall;
  $('#acceptCall').onclick = acceptIncomingCall;
  $('#declineCall').onclick = endCall;
  $('#endCall').onclick = endCall;
}

async function login(e){
  e.preventDefault(); showAuthError('');
  try{
    const data = await api('/api/login', { method:'POST', body: JSON.stringify({ username: $('#loginUsername').value.trim(), password: $('#loginPassword').value }) });
    state.me = data.user; await openApp();
  }catch(err){ showAuthError(err.message); }
}
async function register(e){
  e.preventDefault(); showAuthError('');
  try{
    const data = await api('/api/register', { method:'POST', body: JSON.stringify({ email: $('#registerEmail').value.trim(), username: $('#registerUsername').value.trim(), password: $('#registerPassword').value }) });
    state.me = data.user; await openApp();
  }catch(err){ showAuthError(err.message); }
}
async function logout(){
  try{ await api('/api/logout', { method:'POST' }); }catch{}
  if(state.socket){ try{state.socket.disconnect();}catch{} }
  stopPolling();
  state.me = null; state.activeChatId = null; state.activeChatUser = null;
  show('authScreen'); state.activeTab='login'; renderAuth();
}

async function boot(){
  bind();
  await registerSw();
  try{
    const me = await api('/api/me');
    if(me.user){ state.me = me.user; await openApp(); return; }
  }catch{}
  if(!state.deviceType) show('deviceScreen'); else { setInstallContent(); show('installScreen'); }
}

async function openApp(){
  show('appScreen');
  $('#meUsername').textContent = state.me.username;
  $('#meEmail').textContent = state.me.email || 'не указан';
  connectSocket();
  await syncPushAfterAuth();
  await refreshChats();
  startPolling();
}
function connectSocket(){
  if(state.socket){ try{ state.socket.disconnect(); }catch{} }
  state.socket = io();
  state.socket.on('connect', ()=> state.socket.emit('auth:join', { userId: state.me.id }));
  state.socket.on('chat:refresh', refreshChats);
  state.socket.on('message:new', ({ chatId, message })=>{
    if(chatId === state.activeChatId && !document.querySelector(`.msg[data-id="${message.id}"]`)) {
      appendMessage(message);
      scrollMessages();
    }
    refreshChats();
  });
  state.socket.on('message:deleted', ({ chatId, messageId })=>{
    if(chatId === state.activeChatId){
      const el = document.querySelector(`.msg[data-id="${messageId}"]`); if(el) el.remove();
    }
    refreshChats();
  });
  state.socket.on('call:offer', ({ offer, caller })=>{
    state.currentPeerUserId = caller.id;
    state.pendingOffer = offer;
    $('#callOverlay').classList.remove('hidden');
    $('#callTitle').textContent = `Звонок от ${caller.username}`;
    $('#callStatus').textContent = 'Входящий вызов';
    $('#acceptCall').classList.remove('hidden');
    $('#declineCall').classList.remove('hidden');
    $('#endCall').classList.add('hidden');
  });
  state.socket.on('call:answer', async ({ answer })=>{
    if(state.pc) await state.pc.setRemoteDescription(answer);
    $('#callStatus').textContent = 'Соединение установлено';
  });
  state.socket.on('call:ice-candidate', async ({ candidate })=>{
    try { if(state.pc) await state.pc.addIceCandidate(candidate); } catch {}
  });
  state.socket.on('call:end', closeCallUi);
}

async function refreshChats(){
  const data = await api('/api/chats');
  state.chats = data.chats;
  const wrap = $('#chatList'); wrap.innerHTML='';
  if(!data.chats.length){ wrap.innerHTML = '<div class="empty-card glass" style="padding:18px"><p style="margin:0;color:var(--muted)">Чатов пока нет. Найди пользователя по username.</p></div>'; }
  for(const chat of data.chats){
    const row = document.createElement('div');
    row.className = 'chat-row' + (chat.id===state.activeChatId ? ' active' : '');
    row.innerHTML = `<div class="avatar">${esc((chat.title||'?')[0]||'?').toUpperCase()}</div><div class="chat-meta"><div class="chat-name">${esc(chat.title)}</div><div class="chat-last">${esc(chat.lastMessage || 'Без сообщений')}</div></div><div class="chat-time">${chat.updatedAt ? fmtTime(chat.updatedAt) : ''}</div>`;
    row.onclick = ()=> openChat(chat);
    wrap.appendChild(row);
  }
}

async function searchUsers(){
  const q = $('#searchInput').value.trim();
  const data = await api('/api/users/search?q=' + encodeURIComponent(q));
  const wrap = $('#searchResults'); wrap.innerHTML='';
  data.users.forEach(user=>{
    const row = document.createElement('div');
    row.className='user-card';
    row.innerHTML = `<strong>${esc(user.username)}</strong><div class="sub">${esc(user.email || 'Пользователь Buddha Chat')}</div>`;
    row.onclick = async ()=>{
      const opened = await api('/api/chats/open', { method:'POST', body: JSON.stringify({ username: user.username }) });
      await refreshChats();
      const chat = state.chats.find(c => c.id === opened.chatId) || { id: opened.chatId, title: user.username, peer: user };
      $('#searchResults').innerHTML=''; $('#searchInput').value='';
      await openChat(chat);
    };
    wrap.appendChild(row);
  });
}

async function openChat(chat){
  state.activeChatId = chat.id;
  state.activeChatUser = chat.peer || null;
  state.messageCursor = 0;
  $('#chatTitle').textContent = chat.title;
  $('#messages').innerHTML = '';
  $('#chatPane').classList.remove('hidden');
  $('#chatPane').classList.add('open');
  $('#chatEmpty').classList.add('hidden');
  await pullMessages(true);
  await refreshChats();
}

function appendMessage(message){
  if(document.querySelector(`.msg[data-id="${message.id}"]`)) return;
  const item = document.createElement('div');
  item.className = 'msg ' + (message.mine ? 'me' : 'other');
  item.dataset.id = message.id;
  let attachment = '';
  if(message.file){
    const t = message.file.type || '';
    if(t.startsWith('image/')) attachment = `<a class="attachment preview" href="${message.file.url}" target="_blank"><img src="${message.file.url}" alt="${esc(message.file.name)}"></a>`;
    else if(t.startsWith('video/')) attachment = `<a class="attachment preview" href="${message.file.url}" target="_blank"><video src="${message.file.url}" controls muted playsinline></video></a>`;
    else attachment = `<a class="attachment" href="${message.file.url}" target="_blank">📎 ${esc(message.file.name)}</a>`;
  }
  item.innerHTML = `<div class="msg-text">${esc(message.text || '')}</div>${attachment}<div class="msg-meta"><span>${fmtTime(message.createdAt)}</span>${message.mine ? '<button class="delete-link">Удалить</button>' : ''}</div>`;
  if(message.mine){ item.querySelector('.delete-link').onclick = async ()=>{ await api('/api/messages/' + message.id, { method:'DELETE' }); item.remove(); }; }
  $('#messages').appendChild(item);
}

async function pullMessages(force=false){
  if(!state.activeChatId) return;
  const data = await api(`/api/chats/${state.activeChatId}/messages?since=${force ? 0 : state.messageCursor}`);
  data.messages.forEach(m=>{ appendMessage(m); state.messageCursor = Math.max(state.messageCursor, m.createdAt || 0); });
  scrollMessages();
}
function scrollMessages(){ const box = $('#messages'); box.scrollTop = box.scrollHeight; }
function startPolling(){ stopPolling(); state.pollTimer = setInterval(()=>{ refreshChats().catch(()=>{}); pullMessages(false).catch(()=>{}); }, 1800); }
function stopPolling(){ if(state.pollTimer) clearInterval(state.pollTimer); }

async function sendMessage(e){
  if(e) e.preventDefault();
  if(state.sending || !state.activeChatId) return;
  const text = $('#messageInput').value.trim();
  const file = $('#fileInput').files[0];
  if(!text && !file) return;
  state.sending = true;
  try{
    const fd = new FormData();
    fd.append('text', text);
    if(file) fd.append('file', file);
    await api('/api/chats/' + state.activeChatId + '/messages', { method:'POST', body: fd });
    $('#messageInput').value = '';
    $('#fileInput').value = '';
    $('#fileName').classList.add('hidden');
    $('#fileName').textContent = '';
    await pullMessages(false);
    await refreshChats();
  } finally {
    setTimeout(()=> state.sending = false, 250);
  }
}

async function createPeerConnection(targetUserId){
  state.currentPeerUserId = targetUserId;
  state.pc = new RTCPeerConnection({ iceServers: [{ urls:'stun:stun.l.google.com:19302' }, { urls:'stun:stun1.l.google.com:19302' }] });
  state.pc.onicecandidate = e=>{ if(e.candidate) state.socket.emit('call:ice-candidate', { targetUserId, candidate: e.candidate }); };
  state.pc.ontrack = e=>{ $('#remoteAudio').srcObject = e.streams[0]; };
  state.localStream = await navigator.mediaDevices.getUserMedia({ audio:true, video:false });
  state.localStream.getTracks().forEach(track=> state.pc.addTrack(track, state.localStream));
}
async function startOutgoingCall(){
  if(!state.activeChatUser) return;
  try{
    $('#callOverlay').classList.remove('hidden');
    $('#callTitle').textContent = `Звоним: ${state.activeChatUser.username}`;
    $('#callStatus').textContent = 'Идёт вызов...';
    $('#endCall').classList.remove('hidden');
    $('#acceptCall').classList.add('hidden');
    $('#declineCall').classList.add('hidden');
    await createPeerConnection(state.activeChatUser.id);
    const offer = await state.pc.createOffer();
    await state.pc.setLocalDescription(offer);
    state.socket.emit('call:offer', { chatId: state.activeChatId, targetUserId: state.activeChatUser.id, offer, caller: { id: state.me.id, username: state.me.username } });
  }catch(e){ alert('Не удалось начать звонок'); closeCallUi(); }
}
async function acceptIncomingCall(){
  try{
    $('#acceptCall').classList.add('hidden');
    $('#declineCall').classList.add('hidden');
    $('#endCall').classList.remove('hidden');
    $('#callStatus').textContent = 'Подключаем...';
    await createPeerConnection(state.currentPeerUserId);
    await state.pc.setRemoteDescription(state.pendingOffer);
    const answer = await state.pc.createAnswer();
    await state.pc.setLocalDescription(answer);
    state.socket.emit('call:answer', { targetUserId: state.currentPeerUserId, answer });
    $('#callStatus').textContent = 'Звонок активен';
  } catch { alert('Ошибка звонка'); closeCallUi(); }
}
function endCall(){ try{ if(state.currentPeerUserId) state.socket.emit('call:end', { targetUserId: state.currentPeerUserId }); }catch{} closeCallUi(); }
function closeCallUi(){
  $('#callOverlay').classList.add('hidden');
  $('#acceptCall').classList.add('hidden');
  $('#declineCall').classList.add('hidden');
  $('#endCall').classList.add('hidden');
  $('#callTitle').textContent = 'Аудиозвонок';
  $('#callStatus').textContent = '';
  if(state.pc){ try{ state.pc.close(); }catch{} state.pc = null; }
  if(state.localStream){ state.localStream.getTracks().forEach(t=>t.stop()); state.localStream = null; }
  state.currentPeerUserId = null; state.pendingOffer = null;
}

boot();
