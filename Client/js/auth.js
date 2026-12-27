const authEndpoints = window.FOODIE_API_CONFIG.endpoints.auth;

function clearStoredAuthentication() {
  localStorage.removeItem('foodieToken');
  localStorage.removeItem('foodieUser');
}

async function requestWithAccessToken(url, options, token) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(url, { ...options, headers, credentials: 'include' });
}

window.FoodieAuth = {
  async request(url, options = {}) {
    const currentToken = localStorage.getItem('foodieToken');
    const response = await requestWithAccessToken(url, options, currentToken);
    if (response.status !== 401 || !currentToken) return response;

    const refreshResponse = await fetch(authEndpoints.refresh, { method: 'POST', credentials: 'include' });
    const refreshData = await refreshResponse.json().catch(() => ({}));
    if (!refreshResponse.ok || typeof refreshData.token !== 'string') {
      clearStoredAuthentication();
      return response;
    }

    localStorage.setItem('foodieToken', refreshData.token);
    return requestWithAccessToken(url, options, refreshData.token);
  },

  async logout() {
    try {
      await fetch(authEndpoints.logout, { method: 'POST', credentials: 'include' });
    } catch {
      // Clear local access state even if the API is unreachable.
    } finally {
      clearStoredAuthentication();
    }
  },
};
