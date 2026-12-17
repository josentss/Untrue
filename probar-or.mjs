const key = process.env.OPENROUTER_API_KEY;
if (!key) { console.error('Falta OPENROUTER_API_KEY'); process.exit(1); }
const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: process.env.MODEL || 'openrouter/free',
    messages: [{ role: 'user', content: 'hola' }]
  })
});
console.log(r.status);
console.log((await r.text()).slice(0, 500));
