const API_BASE_URL = String(window.STOCKNOVA_CONFIG && window.STOCKNOVA_CONFIG.apiBaseUrl || '')
  .replace(/\/+$/, '');

const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const submitButton = document.getElementById('login-submit');

async function authRequest(path, options = {}) {
  let response;
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      credentials: 'include',
      headers
    });
  } catch {
    throw new Error('Unable to reach the StockNova authentication service.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }
  if (!response.ok || result.success === false) {
    throw new Error(result.message || `Request failed with status ${response.status}.`);
  }
  return result;
}

authRequest('/api/auth/status')
  .then(session => {
    if (session.authenticated) {
      window.location.replace('/index.html');
    }
  })
  .catch(error => {
    loginError.textContent = error.message;
  });

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  loginError.textContent = '';
  submitButton.disabled = true;
  submitButton.querySelector('span:first-child').textContent = 'Signing in...';

  const formData = new FormData(loginForm);
  try {
    await authRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: formData.get('username'),
        password: formData.get('password')
      })
    });
    document.getElementById('password').value = '';
    window.location.replace('/index.html');
  } catch (error) {
    loginError.textContent = error.message;
    submitButton.disabled = false;
    submitButton.querySelector('span:first-child').textContent = 'Sign in securely';
  }
});
