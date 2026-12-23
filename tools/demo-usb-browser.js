'use strict';

const form = document.querySelector('form');
const field = form.querySelector('input');
const button = form.querySelector('button');
const result = document.querySelector('#result');

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  result.textContent = 'Sending…';
  try {
    const response = await fetch('/api/local-fixture/transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: field.value }),
    });
    result.textContent = response.ok ? (await response.json()).reply : 'Request rejected.';
  } catch {
    result.textContent = 'Could not reach the local simulation.';
  } finally {
    button.disabled = false;
  }
});
