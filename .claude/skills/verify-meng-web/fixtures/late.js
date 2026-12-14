// A page whose text arrives after it opened, like a social post. `?tick` keeps changing text forever, ten times a second.
setTimeout(() => {
  const app = document.getElementById('app');
  app.innerHTML = '<p>The harbour town was <b id="word">resilient</b> after every storm.</p><p id="clock">0</p>';
  if (new URLSearchParams(location.search).has('tick')) setInterval(() => { document.getElementById('clock').textContent = 'now ' + performance.now(); }, 100);
}, 3000);
