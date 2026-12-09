document.addEventListener('DOMContentLoaded', () => {
    const signInTab = document.querySelector('#signinTab');
    const signUpTab = document.querySelector('#signupTab');
    const signInPanel = document.querySelector('#signinPanel');
    const signUpPanel = document.querySelector('#signupPanel');
    const message = document.querySelector('#accessMessage');

    const selectTab = (showSignUp) => {
        if (!signInTab || !signUpTab || !signInPanel || !signUpPanel) return;
        signInTab.setAttribute('aria-selected', String(!showSignUp));
        signUpTab.setAttribute('aria-selected', String(showSignUp));
        signInPanel.hidden = showSignUp;
        signUpPanel.hidden = !showSignUp;
        if (message) {
            message.textContent = '';
            message.className = 'form-message';
        }
    };

    signInTab?.addEventListener('click', () => selectTab(false));
    signUpTab?.addEventListener('click', () => selectTab(true));
    if (signInTab && signUpTab && new URLSearchParams(window.location.search).get('mode') === 'signup') {
        selectTab(true);
    }

    document.querySelectorAll('.access-form').forEach((form) => {
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!message) return;

            const button = form.querySelector('button[type="submit"]');
            const isRegistration = form.id === 'signupPanel';
            const role = form.dataset.role;
            message.className = 'form-message';
            message.textContent = isRegistration ? 'Creating your account…' : 'Signing you in…';
            if (button) button.disabled = true;

            try {
                const body = Object.fromEntries(new FormData(form).entries());
                const response = await fetch(isRegistration ? '/api/auth/register' : '/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...body, role }),
                });
                const result = response.status === 204 ? {} : await response.json();
                if (!response.ok) throw new Error(result.message || 'Unable to complete this request.');

                if (isRegistration && role === 'Partner') {
                    message.className = 'form-message success';
                    message.textContent = result.message;
                    form.reset();
                    return;
                }

                window.location.assign(role === 'Owner' ? 'owner.html' : role === 'Partner' ? 'partner.html' : 'user.html');
            } catch (error) {
                message.className = 'form-message error';
                message.textContent = error instanceof TypeError || error instanceof SyntaxError
                    ? 'Could not reach the Air Mechanic backend. Start it with "npm run dev", then open http://localhost:5000.'
                    : error.message;
            } finally {
                if (button) button.disabled = false;
            }
        });
    });
});
