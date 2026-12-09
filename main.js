document.addEventListener('DOMContentLoaded', async () => {
    const api = async (url, options = {}) => {
        const response = await fetch(url, {
            ...options,
            headers: {
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                ...options.headers,
            },
        });
        const result = response.status === 204 ? null : await response.json();
        if (!response.ok) {
            if (response.status === 401) {
                const role = document.body.dataset.requiredRole;
                window.location.assign(role === 'Owner' ? 'owner-access.html' : role === 'Partner' ? 'partner-access.html' : 'user-access.html');
            }
            throw new Error(result?.message || `Request failed (HTTP ${response.status}).`);
        }
        return result;
    };

    const el = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (className) node.className = className;
        return node;
    };
    const displayError = (target, error) => {
        if (target) {
            target.replaceChildren(el('p', error.message, 'form-message error'));
        } else {
            console.error(error);
        }
    };
    const dateText = (value) => {
        if (!value) return 'Date not set';
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString();
    };

    const role = document.body.dataset.requiredRole;
    if (role) {
        try {
            const { user } = await api('/api/auth/session');
            if (user.role !== role) {
                await api('/api/auth/logout', { method: 'POST' });
                window.location.assign(role === 'Owner' ? 'owner-access.html' : role === 'Partner' ? 'partner-access.html' : 'user-access.html');
                return;
            }
            const sessionName = document.querySelector('#ownerSessionName, #partnerSessionName');
            if (sessionName) sessionName.textContent = user.name;
            const welcome = document.querySelector('#userWelcome');
            if (welcome) welcome.textContent = `Welcome, ${user.name}. Your account and service requests are ready.`;
        } catch (error) {
            displayError(null, error);
            return;
        }
    }

    document.querySelector('#logoutButton')?.addEventListener('click', async () => {
        try {
            await api('/api/auth/logout', { method: 'POST' });
            window.location.assign('index.html');
        } catch (error) {
            window.alert(error.message);
        }
    });

    const appointmentForm = document.querySelector('#appointmentForm');
    const appointmentMessage = document.querySelector('#appointmentMessage');
    const dateInput = appointmentForm?.querySelector('input[name="preferredDate"]');
    if (dateInput) dateInput.min = new Date().toISOString().split('T')[0];

    appointmentForm?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!appointmentMessage) return;
        const button = appointmentForm.querySelector('button[type="submit"]');
        appointmentMessage.className = 'form-message';
        appointmentMessage.textContent = 'Submitting your appointment request…';
        if (button) button.disabled = true;

        try {
            const body = Object.fromEntries(new FormData(appointmentForm).entries());
            const result = await api('/api/appointments', { method: 'POST', body: JSON.stringify(body) });
            appointmentMessage.className = 'form-message success';
            appointmentMessage.textContent = result.persistence === 'mongodb'
                ? `Request received. Save your tracking code: ${result.appointment.trackingCode}`
                : `Request received. Save your tracking code: ${result.appointment.trackingCode}. This server is using temporary memory storage; connect MongoDB for permanent storage.`;
            appointmentForm.reset();
        } catch (error) {
            appointmentMessage.className = 'form-message error';
            appointmentMessage.textContent = error.message;
        } finally {
            if (button) button.disabled = false;
        }
    });

    const trackingForm = document.querySelector('#trackingForm');
    const trackingMessage = document.querySelector('#trackingMessage');
    const trackingResult = document.querySelector('#trackingResult');
    trackingForm?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!trackingMessage || !trackingResult) return;
        const trackingCode = new FormData(trackingForm).get('trackingCode')?.toString().trim();
        if (!trackingCode) return;

        trackingMessage.className = 'form-message';
        trackingMessage.textContent = 'Checking appointment status…';
        trackingResult.hidden = true;
        try {
            const result = await api(`/api/appointments/${encodeURIComponent(trackingCode)}`);
            trackingMessage.textContent = '';
            trackingResult.replaceChildren();
            trackingResult.append(
                el('strong', `Status: ${result.status}`),
                el('p', `${result.aircraft} · ${result.serviceType} · Appointment ${result.trackingCode}`),
                el('p', `Preferred date: ${dateText(result.preferredDate)}`)
            );
            if (result.mechanicName) trackingResult.appendChild(el('p', `Assigned mechanic: ${result.mechanicName}`));
            trackingResult.hidden = false;
        } catch (error) {
            trackingMessage.className = 'form-message error';
            trackingMessage.textContent = error.message;
        }
    });

    const usersTable = document.querySelector('#dataTable tbody');
    if (usersTable) {
        try {
            const users = await api('/api/users');
            usersTable.replaceChildren();
            users.forEach((user) => {
                const row = el('tr');
                [user.id, user.name, user.email, user.phone || '—'].forEach((value) => row.appendChild(el('td', value || '—')));
                usersTable.appendChild(row);
            });
            if (!users.length) {
                const row = el('tr');
                const cell = el('td', 'No accounts registered yet.');
                cell.colSpan = 4;
                row.appendChild(cell);
                usersTable.appendChild(row);
            }
        } catch (error) {
            displayError(document.querySelector('#service-records'), error);
        }
    }

    const dashboardFields = {
        activeAircraft: (value) => String(value),
        maintenanceAlerts: (value) => String(value).padStart(2, '0'),
        onTimeRate: (value) => `${Number(value).toFixed(1)}%`,
    };
    async function loadDashboard() {
        if (!document.querySelector('[data-dashboard]')) return;
        try {
            const dashboard = await api('/api/dashboard');
            Object.entries(dashboardFields).forEach(([field, format]) => {
                const target = document.querySelector(`[data-dashboard="${field}"]`);
                if (target) target.textContent = format(dashboard[field]);
            });
            const status = document.querySelector('#systemStatus');
            const inspection = document.querySelector('#inspectionWindow');
            if (status) status.textContent = dashboard.systemStatus;
            if (inspection) inspection.textContent = dashboard.inspectionWindow;
        } catch (error) {
            displayError(document.querySelector('.stats-grid'), error);
        }
    }
    await loadDashboard();

    const partnerSelectOptions = (partners, assignedId) => {
        const select = el('select');
        select.setAttribute('aria-label', 'Assign mechanic partner');
        const unassigned = el('option', 'Unassigned');
        unassigned.value = '';
        select.appendChild(unassigned);
        partners.filter((partner) => partner.status === 'Active').forEach((partner) => {
            const option = el('option', `${partner.name} (${partner.email})`);
            option.value = partner.id;
            option.selected = partner.id === assignedId;
            select.appendChild(option);
        });
        return select;
    };
    const statusSelect = (status, isPartner) => {
        const select = el('select');
        select.setAttribute('aria-label', 'Appointment status');
        (isPartner ? ['In progress', 'Completed'] : ['Request received', 'Confirmed', 'In progress', 'Completed', 'Cancelled'])
            .forEach((value) => {
                const option = el('option', value);
                option.value = value;
                option.selected = value === status;
                select.appendChild(option);
            });
        return select;
    };
    const appointmentTable = (records, partners, isPartner) => {
        const table = el('table');
        const head = el('thead');
        const heading = el('tr');
        (isPartner
            ? ['Tracking code', 'Customer', 'Aircraft / service', 'Preferred date', 'Status', 'Update']
            : ['Tracking code', 'Customer', 'Aircraft / service', 'Preferred date', 'Status', 'Mechanic', 'Update'])
            .forEach((label) => heading.appendChild(el('th', label)));
        head.appendChild(heading);
        table.appendChild(head);
        const body = el('tbody');
        records.forEach((record) => {
            const row = el('tr');
            [
                record.trackingCode,
                `${record.name} · ${record.email}`,
                `${record.aircraft} · ${record.serviceType}`,
                dateText(record.preferredDate),
            ].forEach((value) => row.appendChild(el('td', value)));
            const statusCell = el('td');
            const status = statusSelect(record.status, isPartner);
            statusCell.appendChild(status);
            row.appendChild(statusCell);

            let assigned = null;
            if (!isPartner) {
                assigned = partnerSelectOptions(partners, record.assignedPartnerId);
                const cell = el('td');
                cell.appendChild(assigned);
                row.appendChild(cell);
            }

            const actionCell = el('td');
            const button = el('button', 'Save');
            button.type = 'button';
            button.className = 'secondary-button';
            button.addEventListener('click', async () => {
                button.disabled = true;
                try {
                    await api(`/api/appointments/${encodeURIComponent(record.trackingCode)}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                            status: status.value,
                            ...(assigned ? { assignedPartnerId: assigned.value || null } : {}),
                        }),
                    });
                    await loadAppointments();
                } catch (error) {
                    window.alert(error.message);
                } finally {
                    button.disabled = false;
                }
            });
            actionCell.appendChild(button);
            row.appendChild(actionCell);
            body.appendChild(row);
        });
        table.appendChild(body);
        return table;
    };

    async function loadAppointments() {
        const ownerContainer = document.querySelector('#ownerAppointments');
        const partnerContainer = document.querySelector('#partnerAppointments');
        const mineContainer = document.querySelector('#myAppointments');
        try {
            if (ownerContainer || partnerContainer) {
                const [records, partners] = await Promise.all([
                    api('/api/appointments'),
                    ownerContainer ? api('/api/partners') : Promise.resolve([]),
                ]);
                const container = ownerContainer || partnerContainer;
                container.replaceChildren(records.length
                    ? appointmentTable(records, partners, Boolean(partnerContainer))
                    : el('p', ownerContainer ? 'No service requests have been submitted.' : 'No jobs are assigned to your partner account yet.'));
                const count = document.querySelector('#partnerAssignmentCount');
                if (count) count.textContent = `${records.length} assigned request${records.length === 1 ? '' : 's'}`;
            } else if (mineContainer) {
                const records = await api('/api/appointments/mine');
                mineContainer.replaceChildren();
                if (!records.length) {
                    mineContainer.appendChild(el('p', 'No account-linked appointment requests yet. You can also track guest bookings by their tracking code.'));
                    return;
                }
                records.forEach((record) => {
                    const card = el('article', undefined, 'info-box');
                    card.append(
                        el('span', record.trackingCode, 'label'),
                        el('strong', `${record.status} · ${record.aircraft} · ${record.serviceType}`),
                        el('p', `Preferred date: ${dateText(record.preferredDate)}${record.mechanicName ? ` · Mechanic: ${record.mechanicName}` : ''}`)
                    );
                    mineContainer.appendChild(card);
                });
            }
        } catch (error) {
            displayError(ownerContainer || partnerContainer || mineContainer, error);
        }
    }
    await loadAppointments();

    const partnerApplications = document.querySelector('#partnerApplications');
    await loadPartnerApplications();

    if (typeof EventSource !== 'undefined') {
        const events = new EventSource('/api/events');
        const refreshLiveData = async () => {
            await Promise.all([
                loadAppointments(),
                loadPartnerApplications(),
                loadDashboard(),
            ]);
        };
        events.addEventListener('appointment-updated', () => {
            refreshLiveData();
        });
        events.addEventListener('dashboard-updated', () => {
            loadDashboard();
        });
        events.addEventListener('user-updated', () => {
            refreshLiveData();
        });
        events.onerror = () => {
            events.close();
        };
    }

    async function loadPartnerApplications() {
        if (!partnerApplications) return;
        const partners = await api('/api/partners');
        const pending = partners.filter((partner) => partner.status === 'Pending');
        partnerApplications.replaceChildren();
        if (!pending.length) {
            partnerApplications.textContent = 'No partner applications are waiting for approval.';
            return;
        }
        pending.forEach((partner) => {
            const row = el('article', undefined, 'info-box');
            row.append(el('strong', partner.name), el('p', `${partner.email} · ${partner.phone}`));
            const approve = el('button', 'Approve partner');
            approve.type = 'button';
            approve.className = 'secondary-button';
            approve.addEventListener('click', async () => {
                approve.disabled = true;
                try {
                    await api(`/api/users/${encodeURIComponent(partner.id)}/status`, {
                        method: 'PATCH',
                        body: JSON.stringify({ status: 'Active' }),
                    });
                    await loadPartnerApplications();
                } catch (error) {
                    window.alert(error.message);
                } finally {
                    approve.disabled = false;
                }
            });
            row.appendChild(approve);
            partnerApplications.appendChild(row);
        });
    }
});
