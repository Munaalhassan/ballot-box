/* ═══════════════════════════════════════════════════════════════
   BallotBox — Secure Online Voting System
   Complete Application Logic for API Backend (Final Polish)
   ═══════════════════════════════════════════════════════════════ */

// ─── API Wrapper ───
const API = {
    getToken() { return localStorage.getItem('bb_token'); },
    setToken(token) { localStorage.setItem('bb_token', token); },
    removeToken() { localStorage.removeItem('bb_token'); },
    async request(endpoint, method = 'GET', body = null) {
        const headers = { 'Content-Type': 'application/json' };
        const token = this.getToken();
        if (token) headers['Authorization'] = `Bearer ${token}`;
        
        const options = { method, headers };
        if (body) options.body = JSON.stringify(body);
        
        const res = await fetch(endpoint, options);
        // Handle CSV/Blob responses
        const contentType = res.headers.get('Content-Type') || '';
        if (contentType.toLowerCase().includes('text/csv')) {
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = endpoint.split('/').pop() + '.csv';
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            return { message: 'Downloaded' };
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || 'API Request Failed');
        return data;
    }
};

// ─── State ───
const State = {
    currentUser: null,
    currentPage: 'landing',
    activeElection: null,
    voting: {
        election: null,
        positions: [],
        currentIndex: 0,
        selections: {} // { 'PositionName': candidateObject }
    },
    timerInterval: null
};

// ─── Utilities ───
function showToast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const icons = {
        success: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>',
        error: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
        info: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
    };
    toast.innerHTML = `${icons[type] || icons.info}<span>${msg}</span>`;
    container.appendChild(toast);
    setTimeout(() => { toast.classList.add('toast-out'); setTimeout(() => toast.remove(), 300); }, 4000);
}

function copyToClipboard(text, btn) {
    navigator.clipboard.writeText(text).then(() => {
        const originalHtml = btn.innerHTML;
        btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent-emerald)" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
        setTimeout(() => { btn.innerHTML = originalHtml; }, 2000);
        showToast('Copied to clipboard', 'info');
    });
}

// ─── Navigation ───
async function navigateTo(pageId) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    const page = document.getElementById('page-' + pageId);
    if (page) page.classList.add('active');
    State.currentPage = pageId;
    updateNav();
    window.scrollTo(0, 0);
    
    if (pageId === 'results') {
        if (State.currentUser?.role !== 'admin') {
            showToast('Live results are restricted to administrators', 'info');
            navigateTo('landing');
            return;
        }
        await renderResults();
    }
    
    if (pageId === 'voting') await initVotingWizard();
    if (pageId === 'admin') await renderAdminDashboard();
}

function updateNav() {
    const navLinks = document.getElementById('nav-links');
    const navUser = document.getElementById('nav-user-area');
    if (!navLinks) return;
    navLinks.innerHTML = '';
    navUser.innerHTML = '';

    if (State.currentUser) {
        if (State.currentUser.role === 'voter') {
            navLinks.innerHTML = `
                <button class="nav-link ${State.currentPage === 'voting' ? 'active' : ''}" onclick="navigateTo('voting')">Vote</button>
                <button class="nav-link ${State.currentPage === 'results' ? 'active' : ''}" onclick="navigateTo('results')">Results</button>
            `;
            navUser.innerHTML = `
                <div class="nav-user-info"><span class="nav-user-name">${State.currentUser.name}</span><span class="nav-user-role">${State.currentUser.voterId}</span></div>
                <button class="btn-logout" onclick="logout()">Logout</button>
            `;
        } else if (State.currentUser.role === 'admin') {
            navLinks.innerHTML = `
                <button class="nav-link active" onclick="navigateTo('admin')">Dashboard</button>
                <button class="nav-link" onclick="navigateTo('results')">Public Results</button>
            `;
            navUser.innerHTML = `
                <div class="nav-user-info"><span class="nav-user-name">Administrator</span><span class="nav-user-role">Admin Portal</span></div>
                <button class="btn-logout" onclick="logout()">Logout</button>
            `;
        }
    } else {
        navLinks.innerHTML = `
            <button class="nav-link" onclick="navigateTo('voter-login')">Voter Login</button>
            <button class="nav-link" onclick="navigateTo('admin-login')">Admin</button>
        `;
    }
}

async function logout() {
    try { await API.request('/api/auth/logout', 'POST'); } catch(e) {}
    API.removeToken();
    State.currentUser = null;
    State.selectedCandidate = null;
    showToast('Logged out successfully', 'info');
    navigateTo('landing');
}

// ─── Auth Handlers ───
async function handleVoterLogin(e) {
    e.preventDefault();
    const btn = document.getElementById('voter-login-btn');
    btn.disabled = true;
    const voterId = document.getElementById('voter-id-input').value.trim();
    const password = document.getElementById('voter-password-input').value;
    const errorEl = document.getElementById('voter-login-error');
    errorEl.classList.add('hidden');

    try {
        const res = await API.request('/api/auth/login', 'POST', { username: voterId, password });
        API.setToken(res.token);
        State.currentUser = res.user;
        showToast(`Welcome back, ${res.user.name}!`, 'success');
        if (res.user.role === 'admin') {
            navigateTo('admin');
        } else {
            // Check for active election immediately for voters
            const check = await API.request('/api/voter/active_election');
            if (check.active) navigateTo('voting');
            else navigateTo('landing');
        }
    } catch (err) {
        errorEl.textContent = err.message;
        errorEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
}

async function handleVoterRegister(e) {
    e.preventDefault();
    const btn = document.getElementById('voter-register-btn');
    btn.disabled = true;
    const voterId = document.getElementById('reg-voter-id').value.trim();
    const name = document.getElementById('reg-full-name').value.trim();
    const password = document.getElementById('reg-password').value;
    const confirmPassword = document.getElementById('reg-confirm-password').value;
    const errorEl = document.getElementById('voter-register-error');
    errorEl.classList.add('hidden');

    if (password !== confirmPassword) {
        errorEl.textContent = 'Passwords do not match.';
        errorEl.classList.remove('hidden');
        btn.disabled = false; return;
    }

    try {
        await API.request('/api/auth/register', 'POST', { voter_id: voterId, name, password });
        showToast('Account created! You can now login.', 'success');
        document.getElementById('voter-register-form').reset();
        navigateTo('voter-login');
    } catch (err) {
        errorEl.textContent = err.message;
        errorEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
}

async function handleAdminLogin(e) {
    e.preventDefault();
    const btn = document.getElementById('admin-login-btn');
    btn.disabled = true;
    const username = document.getElementById('admin-username').value.trim();
    const password = document.getElementById('admin-password').value;
    const errorEl = document.getElementById('admin-login-error');
    errorEl.classList.add('hidden');

    try {
        const res = await API.request('/api/auth/login', 'POST', { username, password });
        if (res.user.role !== 'admin') throw new Error("Not an admin account");
        API.setToken(res.token);
        State.currentUser = res.user;
        showToast('Welcome, Administrator!', 'success');
        document.getElementById('admin-login-form').reset();
        navigateTo('admin');
    } catch (err) {
        errorEl.textContent = err.message;
        errorEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
}

// ─── Voting Wizard ───
async function initVotingWizard() {
    try {
        const data = await API.request('/api/voter/active_election');
        if (!data.active) {
            showToast(data.message, 'info');
            return navigateTo('landing');
        }
        
        if (data.already_voted) {
            document.getElementById('page-voting').innerHTML = `
                <div class="already-voted-voter">
                    <div class="av-icon"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></div>
                    <h2>You Have Already Voted!</h2>
                    <p>Your vote for <strong>${data.election.title}</strong> has been securely recorded.</p>
                    <button class="btn btn-primary" onclick="navigateTo('landing')">Back to Home</button>
                </div>
            `;
            return;
        }

        State.voting = {
            election: data.election,
            positions: data.positions,
            candidates: data.candidates,
            currentIndex: 0,
            selections: {}
        };
        
        renderWizardStep();
    } catch(e) {
        showToast(e.message, 'error');
        navigateTo('landing');
    }
}

function renderWizardStep() {
    const { positions, currentIndex, candidates, selections } = State.voting;
    const isReview = currentIndex === positions.length;
    
    // UI Elements
    const title = document.getElementById('wizard-category-title');
    const desc = document.getElementById('wizard-category-desc');
    const grid = document.getElementById('wizard-step-candidates');
    const review = document.getElementById('wizard-step-review');
    const prevBtn = document.getElementById('btn-wizard-prev');
    const nextBtn = document.getElementById('btn-wizard-next');
    const progressBar = document.getElementById('voting-progress-bar');

    // Progress
    const progress = ((currentIndex) / positions.length) * 100;
    progressBar.style.width = `${progress}%`;

    if (!isReview) {
        const currentPos = positions[currentIndex];
        title.textContent = currentPos;
        desc.textContent = `Choose your candidate for ${currentPos}`;
        
        grid.classList.add('active');
        review.classList.remove('active');
        
        const posCandidates = candidates.filter(c => c.position === currentPos);
        const gridEl = document.getElementById('voting-candidates-grid');
        gridEl.innerHTML = posCandidates.map(c => `
            <div class="candidate-card ${selections[currentPos]?.id === c.id ? 'active' : ''}" onclick="selectWizardCandidate('${c.id}')">
                <div class="candidate-photo-wrapper">
                    <img src="${c.image_url || 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&q=80&w=200'}" alt="${c.name}">
                </div>
                <h3>${c.name}</h3>
                <p>${c.bio || 'No bio available'}</p>
                <div class="selection-indicator">SELECTED</div>
            </div>
        `).join('');

        prevBtn.style.visibility = currentIndex === 0 ? 'hidden' : 'visible';
        nextBtn.textContent = selections[currentPos] ? 'Next' : 'Skip Category';
        nextBtn.onclick = () => { State.voting.currentIndex++; renderWizardStep(); };
        prevBtn.onclick = () => { State.voting.currentIndex--; renderWizardStep(); };
    } else {
        title.textContent = "Final Review";
        desc.textContent = "Last chance to verify your ballot";
        progressBar.style.width = '100%';

        grid.classList.remove('active');
        review.classList.add('active');
        
        const reviewList = document.getElementById('voting-review-list');
        reviewList.innerHTML = positions.map(pos => {
            const sel = selections[pos];
            return `
                <div class="review-item">
                    <div class="review-item-info">
                        <img src="${sel?.image_url || 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&q=80&w=100'}" class="review-photo">
                        <div class="review-details">
                            <span>${pos}</span>
                            <h4>${sel ? sel.name : '— Abstain —'}</h4>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        prevBtn.style.visibility = 'visible';
        nextBtn.textContent = 'CONFIRM & SUBMIT VOTE';
        nextBtn.classList.add('btn-confirm-final');
        nextBtn.onclick = submitFinalWizardVote;
        prevBtn.onclick = () => { State.voting.currentIndex--; renderWizardStep(); };
    }
}

function selectWizardCandidate(cid) {
    const { positions, currentIndex, candidates } = State.voting;
    const currentPos = positions[currentIndex];
    const candidate = candidates.find(c => c.id === cid);
    State.voting.selections[currentPos] = candidate;
    renderWizardStep();
}

async function submitFinalWizardVote() {
    const { election, selections, positions } = State.voting;
    try {
        // We cast each vote sequentially to the existing backend which handles it perfectly
        // (Existing backend UNIQUE check handles the 'integrity' of one vote per position)
        for(let pos of positions) {
            const candidate = selections[pos];
            if (candidate) {
                await API.request('/api/vote', 'POST', {
                    election_id: election.id,
                    candidate_id: candidate.id,
                    position: pos
                });
            }
        }
        
        // Show success animation
        document.getElementById('vote-success-overlay').classList.remove('hidden');
        setTimeout(() => {
            document.getElementById('vote-success-overlay').classList.add('hidden');
            navigateTo('landing');
        }, 4000);
    } catch(e) {
        showToast(e.message, 'error');
    }
}

function startCountdown(endTime, container) {
    if (State.timerInterval) clearInterval(State.timerInterval);
    const end = new Date(endTime).getTime();
    
    const update = () => {
        const now = new Date().getTime();
        const diff = end - now;
        
        if (diff <= 0) {
            container.innerHTML = '<div class="timer-box"><span class="timer-val">ELECTION CLOSED</span></div>';
            clearInterval(State.timerInterval);
            renderVotingPage();
            return;
        }
        
        const h = Math.floor(diff / (1000 * 60 * 60));
        const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const s = Math.floor((diff % (1000 * 60)) / 1000);
        
        container.innerHTML = `
            <div class="timer-box">
                <div class="timer-unit"><span class="timer-val">${String(h).padStart(2, '0')}</span><span class="timer-label">hrs</span></div>
                <div class="timer-sep">:</div>
                <div class="timer-unit"><span class="timer-val">${String(m).padStart(2, '0')}</span><span class="timer-label">min</span></div>
                <div class="timer-sep">:</div>
                <div class="timer-unit"><span class="timer-val">${String(s).padStart(2, '0')}</span><span class="timer-label">sec</span></div>
            </div>
        `;
    };
    
    update();
    State.timerInterval = setInterval(update, 1000);
}

// ─── Results & Charts ───
async function renderResults() {
    const elections = await API.request('/api/elections');
    const activeEl = elections.find(el => el.status === 'active') || elections[0];
    if (!activeEl) return;

    const candidates = await API.request(`/api/candidates?election_id=${activeEl.id}`);
    const votesData = await API.request('/api/results');
    const elVotes = votesData.filter(v => v.election_id === activeEl.id);
    const totalVotes = elVotes.reduce((acc, curr) => acc + curr.voteCount, 0);

    document.getElementById('results-total-votes').textContent = `${totalVotes} total votes`;
    document.getElementById('results-last-updated').textContent = 'Last updated: ' + new Date().toLocaleTimeString();

    const results = candidates.map(c => {
        const count = elVotes.find(v => v.candidate_id === c.id)?.voteCount || 0;
        return { ...c, voteCount: count, percentage: totalVotes > 0 ? ((count / totalVotes) * 100).toFixed(1) : 0 };
    }).sort((a, b) => b.voteCount - a.voteCount);

    const colors = ['#4F46E5', '#14B8A6', '#F59E0B', '#F43F5E', '#10B981', '#818CF8'];
    document.getElementById('results-grid').innerHTML = results.map((r, i) => `
        <div class="result-card ${i === 0 && r.voteCount > 0 ? 'winner' : ''}">
            <div class="result-card-header">
                <div class="result-avatar" style="background: ${colors[i % colors.length]}">${r.name.charAt(0)}</div>
                <div><div class="result-name">${r.name}</div><div class="result-position">${r.position}</div></div>
            </div>
            <div class="result-bar-track"><div class="result-bar-fill" style="width: ${r.percentage}%; background: ${colors[i % colors.length]}"></div></div>
            <div class="result-stats"><span>${r.voteCount} votes</span><span>${r.percentage}%</span></div>
        </div>
    `).join('');

    drawChart(results, colors);
}

function drawChart(results, colors) {
    const canvas = document.getElementById('results-chart');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width = canvas.offsetWidth;
    const h = canvas.height = 300;
    ctx.clearRect(0, 0, w, h);
    if (!results.length) return;

    const maxVotes = Math.max(...results.map(r => r.voteCount), 1);
    const barW = Math.min(60, (w - 100) / results.length - 20);
    const startX = (w - (results.length * (barW + 20))) / 2;

    results.forEach((r, i) => {
        const barH = (r.voteCount / maxVotes) * 200;
        const x = startX + i * (barW + 20);
        const y = h - 40 - barH;

        ctx.fillStyle = colors[i % colors.length];
        ctx.fillRect(x, y, barW, barH);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '10px Inter';
        ctx.textAlign = 'center';
        ctx.fillText(r.name.slice(0, 8), x + barW/2, h - 20);
        ctx.fillStyle = 'white';
        ctx.fillText(r.voteCount, x + barW/2, y - 5);
    });
}

// ─── Admin Dashboard Logic ───
async function renderAdminDashboard() {
    await populateAdminDropdowns();
    await updateOverviewCards();
    await updateAnalytics();
    await renderVotersTable();
    await renderElectionsList();
    await renderAuditLog();
}

async function populateAdminDropdowns() {
    try {
        const elections = await API.request('/api/elections');
        const opts = elections.map(e => `<option value="${e.id}">${e.status === 'active' ? '🟢' : '⚪'} ${e.title}</option>`).join('');
        const ids = ['candidate-election-select', 'order-election-select', 'results-election-select'];
        ids.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                const currentVal = el.value;
                el.innerHTML = '<option value="">Select Election</option>' + opts;
                if (currentVal && opts.includes(currentVal)) el.value = currentVal;
            }
        });
    } catch(e) { console.error('Failed to populate dropdowns:', e); }
}

async function updateOverviewCards() {
    try {
        const stats = await API.request('/api/admin/overview');
        document.getElementById('ov-total-voters').textContent = stats.total_voters;
        document.getElementById('ov-total-elections').textContent = stats.total_elections;
        document.getElementById('ov-total-votes').textContent = stats.total_votes;
        document.getElementById('ov-total-candidates').textContent = stats.total_candidates;
    } catch(e) {}
}

async function updateAnalytics() {
    try {
        const data = await API.request('/api/admin/analytics');
        document.getElementById('participation-percent').textContent = data.participation + '%';
        drawParticipationGauge(data.participation);
        
        const details = document.getElementById('participation-details');
        details.innerHTML = `
            <div class="p-detail-item"><span class="p-detail-label">Voter IDs Available</span><span class="p-detail-val">${data.voter_stats.available || 0}</span></div>
            <div class="p-detail-item"><span class="p-detail-label">Voter IDs Registered</span><span class="p-detail-val">${data.voter_stats.used || 0}</span></div>
        `;
    } catch(e) {}
}

function drawParticipationGauge(percent) {
    const canvas = document.getElementById('participation-gauge');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h - 10;
    const radius = 90;

    // Background track
    ctx.beginPath();
    ctx.arc(cx, cy, radius, Math.PI, 0);
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Foreground track
    ctx.beginPath();
    ctx.arc(cx, cy, radius, Math.PI, Math.PI + (Math.PI * (percent / 100)));
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#4F46E5');
    grad.addColorStop(1, '#14B8A6');
    ctx.strokeStyle = grad;
    ctx.stroke();
}

async function renderVotersTable() {
    try {
        const search = document.getElementById('search-voters')?.value.toUpperCase() || '';
        const data = await API.request('/api/admin/voter_ids');
        const tbody = document.getElementById('voters-table-body');
        
        const filtered = data.filter(v => v.id.includes(search) || (v.registered_name || '').toUpperCase().includes(search));
        
        tbody.innerHTML = filtered.map(v => `
            <tr>
                <td><code style="color:var(--accent-indigo-light)">${v.id}</code></td>
                <td>${v.registered_name || '—'}</td>
                <td><span class="status-badge ${v.status === 'used' ? 'status-used' : 'status-active'}">${v.status === 'used' ? 'Registered' : 'Available'}</span></td>
                <td>${v.has_voted ? '<span class="status-badge status-used">Yes</span>' : '<span class="status-badge status-pending">No</span>'}</td>
                <td style="display:flex;gap:8px">
                    <button class="copy-btn" onclick="copyToClipboard('${v.id}', this)" title="Copy ID">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                    </button>
                    ${v.status === 'available' ? `<button class="btn btn-danger btn-sm" onclick="deleteVoterId('${v.id}')">Delete</button>` : ''}
                </td>
            </tr>
        `).join('');
    } catch(e) {}
}

async function renderElectionsList() {
    try {
        const elections = await API.request('/api/elections');
        const list = document.getElementById('elections-list');
        list.innerHTML = elections.map(el => `
            <div class="election-card">
                <div class="election-card-info">
                    <h4>${el.title}</h4>
                    <p>${el.description}</p>
                    <div class="election-card-meta"><span class="status-badge status-${el.status}">${el.status}</span></div>
                </div>
                <div class="election-card-actions">
                    ${el.status === 'draft' ? `<button class="btn btn-primary btn-sm" onclick="setElectionStatus('${el.id}', 'active')">Activate</button>` : ''}
                    ${el.status === 'active' ? `<button class="btn btn-danger btn-sm" onclick="setElectionStatus('${el.id}', 'ended')">End Now</button>` : ''}
                </div>
            </div>
        `).join('');
    } catch(e) {}
}

window.setElectionStatus = async (eid, status) => {
    try {
        await API.request(`/api/admin/elections/${eid}/status`, 'POST', { status });
        showToast(`Election ${status === 'active' ? 'activated' : 'ended'}`, 'success');
        renderAdminDashboard();
    } catch(err) { showToast(err.message, 'error'); }
};

window.deleteVoterId = async (vid) => {
    if (!confirm('Are you sure you want to delete this ID?')) return;
    try {
        await API.request(`/api/admin/voter_ids/${vid}`, 'DELETE');
        showToast('Voter ID deleted', 'success');
        renderVotersTable();
    } catch(err) { showToast(err.message, 'error'); }
};

window.copyToClipboard = (text, btn) => {
    navigator.clipboard.writeText(text).then(() => {
        const originalIcon = btn.innerHTML;
        btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
        setTimeout(() => btn.innerHTML = originalIcon, 2000);
    });
};

async function renderCandidatesAdmin() {
    const select = document.getElementById('candidate-election-select');
    const container = document.getElementById('candidates-list-admin');
    const eid = select?.value;
    if (!eid) { 
        if (container) container.innerHTML = '<div class="no-data">Select an election to manage candidates</div>'; 
        return; 
    }
    
    try {
        const candidates = await API.request(`/api/admin/candidates/${eid}`);
        if (container) {
            if (candidates.length === 0) {
                container.innerHTML = '<div class="no-data">No candidates yet. Add your first candidate!</div>';
            } else {
                container.innerHTML = candidates.map(c => `
                    <div class="candidate-admin-item">
                        <div class="ca-photo">${c.photo_url ? `<img src="${c.photo_url}" alt="${c.name}">` : '👤'}</div>
                        <div class="ca-info">
                            <h4>${c.name}</h4>
                            <p>${c.position}</p>
                        </div>
                        <button class="btn btn-danger btn-sm" onclick="deleteCandidate('${c.id}')">Remove</button>
                    </div>
                `).join('');
            }
        }
    } catch(e) { showToast(e.message, 'error'); }
}

window.deleteCandidate = async (cid) => {
    if (!confirm('Remove this candidate?')) return;
    try {
        await API.request(`/api/admin/candidates/${cid}`, 'DELETE');
        showToast('Candidate removed', 'success');
        renderCandidatesAdmin();
    } catch(err) { showToast(err.message, 'error'); }
};

async function renderAdminAuditLog() {
    await renderAuditLog();
}

async function renderAuditLog() {
    try {
        const log = await API.request('/api/admin/audit');
        const container = document.getElementById('admin-audit-log');
        const list = document.getElementById('activity-list');
        
        container.innerHTML = log.map(entry => {
            let msg = entry.message || '';
            let ip = 'Unknown';
            const ipMatch = msg.match(/\[IP: (.*?)\]/);
            if (ipMatch) { ip = ipMatch[1]; msg = msg.replace(ipMatch[0], '').trim(); }
            return `
                <div class="audit-entry">
                    <div class="audit-time">${new Date(entry.timestamp).toLocaleString()}</div>
                    <div class="audit-type ${entry.type}">${entry.type}</div>
                    <div class="audit-message">${msg}<span class="audit-ip">Origin IP: ${ip}</span></div>
                </div>
            `;
        }).join('');
        
        list.innerHTML = log.slice(0, 10).map(entry => {
            let msg = entry.message.replace(/\[IP: .*?\]/, '').trim();
            return `<div class="activity-item"><span class="activity-time">${new Date(entry.timestamp).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</span><span class="activity-text">${msg}</span></div>`;
        }).join('');
    } catch(e) {}
}

// ─── Initialization ───
document.addEventListener('DOMContentLoaded', () => {
    // Basic loading logic
    setTimeout(() => {
        document.getElementById('loading-screen')?.classList.add('fade-out');
        document.getElementById('app')?.classList.remove('hidden');
    }, 1000);

    // Sidebar Tab Switching (EVENT DELEGATION - STABLE)
    document.querySelector('.sidebar-nav')?.addEventListener('click', async (e) => {
        const link = e.target.closest('.sidebar-link');
        if (!link) return;
        e.preventDefault();
        const tab = link.dataset.tab;
        if (!tab) return;
        
        document.querySelectorAll('.sidebar-link').forEach(l => l.classList.remove('active'));
        link.classList.add('active');
        
        document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
        const targetTab = document.getElementById('tab-' + tab);
        if (targetTab) {
            targetTab.classList.add('active');
            
            // Ensure dropdowns are ready for tabs that need them
            if (tab.startsWith('admin-')) await populateAdminDropdowns();

            if (tab === 'admin-overview') renderAdminDashboard();
            if (tab === 'admin-voters') renderVotersTable();
            if (tab === 'admin-elections') renderElectionsList();
            if (tab === 'admin-candidates') renderCandidatesAdmin();
            if (tab === 'admin-results') renderAdminResults();
            if (tab === 'admin-audit') renderAuditLog();
            if (tab === 'admin-category-order') renderCategoryOrderTab();
        }
    });

    // Modal Opening Listeners (EVENT DELEGATION - ROBUST)
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('#btn-create-election, #btn-add-candidate, #btn-open-bulk-modal');
        if (!btn) return;

        const modalId = {
            'btn-create-election': 'modal-create-election',
            'btn-add-candidate': 'modal-add-candidate',
            'btn-open-bulk-modal': 'modal-bulk-voters'
        }[btn.id];

        if (btn.id === 'btn-add-candidate') {
            const eid = document.getElementById('candidate-election-select')?.value;
            if (!eid) return showToast('Please select an election from the list first', 'info');
            document.getElementById('candidate-election-id').value = eid;
        }

        const modal = document.getElementById(modalId);
        if (modal) modal.classList.remove('hidden');
    });

    // Close Modal Listeners (Generic)
    document.querySelectorAll('.btn-close-modal, .btn-cancel-modal').forEach(btn => {
        btn.addEventListener('click', () => {
            btn.closest('.modal-overlay').classList.add('hidden');
        });
    });

    // Form Submissions
    document.getElementById('form-create-election')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = document.getElementById('election-title').value.trim();
        const description = document.getElementById('election-desc').value.trim();
        try {
            await API.request('/api/admin/elections', 'POST', { title, description });
            e.target.closest('.modal-overlay').classList.add('hidden');
            e.target.reset();
            showToast('Election created as draft', 'success');
            renderElectionsList(); 
        } catch(err) { showToast(err.message, 'error'); }
    });

    document.getElementById('form-add-candidate')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const election_id = document.getElementById('candidate-election-id').value;
        const name = document.getElementById('candidate-name').value.trim();
        const position = document.getElementById('candidate-position').value.trim();
        const bio = document.getElementById('candidate-bio').value.trim();
        const photo_url = document.getElementById('candidate-photo').value.trim();
        try {
            await API.request('/api/admin/candidates', 'POST', { election_id, name, position, bio, photo_url });
            e.target.closest('.modal-overlay').classList.add('hidden');
            e.target.reset();
            showToast('Candidate added successfully', 'success');
            renderCandidatesAdmin();
        } catch(err) { showToast(err.message, 'error'); }
    });

    document.getElementById('form-bulk-voters')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const prefix = document.getElementById('bulk-prefix').value.trim().toUpperCase();
        const count = parseInt(document.getElementById('bulk-count').value);
        try {
            await API.request('/api/admin/voter_ids/bulk', 'POST', { prefix, count, start: 1 });
            e.target.closest('.modal-overlay').classList.add('hidden');
            e.target.reset();
            showToast(`Generated ${count} IDs`, 'success');
            renderVotersTable();
        } catch(err) { showToast(err.message, 'error'); }
    });

    document.getElementById('form-single-voter-id')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = document.getElementById('single-voter-id-input');
        const vid = input.value.trim();
        try {
            await API.request('/api/admin/voter_ids', 'POST', { id: vid });
            input.value = '';
            showToast('Voter ID created', 'success');
            renderVotersTable();
        } catch(err) { showToast(err.message, 'error'); }
    });

    // Voter Import
    const importInput = document.getElementById('input-import-csv');
    document.getElementById('btn-import-voter-ids')?.addEventListener('click', () => importInput?.click());
    importInput?.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const formData = new FormData();
        formData.append('file', file);
        try {
            const res = await fetch('/api/admin/voter_ids/import', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${API.getToken()}` },
                body: formData
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || 'Import failed');
            showToast(data.message, 'success');
            renderVotersTable();
        } catch(err) { showToast(err.message, 'error'); }
        finally { importInput.value = ''; }
    });

    // Global Navigation & Auth
    document.getElementById('search-voters')?.addEventListener('input', renderVotersTable);
    document.getElementById('candidate-election-select')?.addEventListener('change', renderCandidatesAdmin);
    
    const navMap = {
        'btn-voter-login': 'voter-login',
        'btn-admin-login': 'admin-login',
        'btn-view-results': 'results',
        'nav-brand-link': 'landing',
        'link-voter-register': 'voter-register',
        'link-to-voter-login': 'voter-login',
        'link-back-from-voter-login': 'landing',
        'link-back-from-voter-register': 'landing',
        'link-back-from-admin-login': 'landing'
    };
    Object.entries(navMap).forEach(([id, page]) => {
        document.getElementById(id)?.addEventListener('click', (e) => {
            e.preventDefault();
            navigateTo(page);
        });
    });

    document.getElementById('voter-login-form')?.addEventListener('submit', handleVoterLogin);
    document.getElementById('voter-register-form')?.addEventListener('submit', handleVoterRegister);
    document.getElementById('admin-login-form')?.addEventListener('submit', handleAdminLogin);
    document.getElementById('btn-confirm-vote')?.addEventListener('click', () => {
        submitFinalWizardVote();
    });

    // Refresh Results
    setInterval(() => { if (State.currentPage === 'results') renderResults(); }, 5000);

    // Landing Page Stats
    (async () => {
        try {
            const stats = await API.request('/api/stats/public');
            const animate = (id, target) => {
                const el = document.getElementById(id);
                if (!el) return;
                let current = 0;
                const step = Math.max(1, Math.floor(target / 30));
                const itv = setInterval(() => {
                    current += step;
                    if (current >= target) { current = target; clearInterval(itv); }
                    el.textContent = current.toLocaleString();
                }, 30);
            };
            animate('stat-total-votes', stats.total_votes);
            animate('stat-total-elections', stats.total_elections);
            animate('stat-total-voters', stats.total_voters);
        } catch(e) {}
    })();
});

// ─── Admin Category Order ───
async function renderCategoryOrderTab() {
    const list = document.getElementById('order-list');
    const select = document.getElementById('order-election-select');
    if (!list || !select) return;
    
    try {
        const eid = select.value;
        if (!eid) {
            const elections = await API.request('/api/elections');
            select.innerHTML = '<option value="">Select Election</option>' + 
                elections.map(e => `<option value="${e.id}">${e.title}</option>`).join('');
            select.onchange = renderCategoryOrderTab;
            list.innerHTML = '<div class="no-data">Select an election to manage categories</div>';
            return;
        }

        const positions = await API.request(`/api/admin/positions/${eid}`);
        list.innerHTML = positions.map(p => `
            <div class="order-item">
                <span>${p.position}</span>
                <div class="order-controls">
                    <label>Priority:</label>
                    <input type="number" class="order-input" data-pos="${p.position}" value="${p.priority}">
                </div>
            </div>
        `).join('');

        document.getElementById('btn-save-positions-order').onclick = async () => {
            const orders = Array.from(document.querySelectorAll('.order-input')).map(input => ({
                position: input.dataset.pos,
                priority: parseInt(input.value)
            }));
            await API.request('/api/admin/positions/order', 'POST', { election_id: eid, orders });
            showToast('Sequence saved successfully', 'success');
        };
    } catch(e) { showToast(e.message, 'error'); }
}

async function renderAuditLog() {
    try {
        const log = await API.request('/api/admin/audit');
        const container = document.getElementById('admin-audit-log');
        const list = document.getElementById('activity-list');
        
        if (container) {
            container.innerHTML = log.map(entry => {
                let msg = entry.message || '';
                let ip = 'Unknown';
                const ipMatch = msg.match(/\[IP: (.*?)\]/);
                if (ipMatch) { ip = ipMatch[1]; msg = msg.replace(ipMatch[0], '').trim(); }
                return `
                    <div class="audit-entry">
                        <div class="audit-time">${new Date(entry.timestamp).toLocaleString()}</div>
                        <div class="audit-type ${entry.type}">${entry.type}</div>
                        <div class="audit-message">${msg}<span class="audit-ip">Origin IP: ${ip}</span></div>
                    </div>
                `;
            }).join('');
        }
        
        if (list) {
            list.innerHTML = log.slice(0, 10).map(entry => {
                let msg = entry.message.replace(/\[IP: .*?\]/, '').trim();
                return `<div class="activity-item"><span class="activity-time">${new Date(entry.timestamp).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</span><span class="activity-text">${msg}</span></div>`;
            }).join('');
        }
    } catch(e) {}
}

async function renderAdminResults() {
    const select = document.getElementById('results-election-select');
    const container = document.getElementById('admin-results-grid');
    if (!select || !container) return;

    try {
        const elections = await API.request('/api/elections');
        if (select.options.length <= 1) {
            select.innerHTML = '<option value="">Select Election</option>' + 
                elections.map(e => `<option value="${e.id}">${e.status === 'active' ? '🟢' : '⚪'} ${e.title}</option>`).join('');
            select.onchange = renderAdminResults;
        }

        const eid = select.value;
        if (!eid) {
            container.innerHTML = '<div class="no-data">Select an election to view analytic results</div>';
            return;
        }

        const candidates = await API.request(`/api/candidates?election_id=${eid}`);
        const votesData = await API.request('/api/results');
        const elVotes = votesData.filter(v => v.election_id === eid);
        const totalVotes = elVotes.reduce((acc, curr) => acc + (curr.voteCount || 0), 0);

        const results = candidates.map(c => {
            const count = elVotes.find(v => v.candidate_id === c.id)?.voteCount || 0;
            return { ...c, voteCount: count, percentage: totalVotes > 0 ? ((count / totalVotes) * 100).toFixed(1) : 0 };
        }).sort((a, b) => b.voteCount - a.voteCount);

        container.innerHTML = results.map(r => `
            <div class="result-card-admin">
                <div class="rca-info">
                    <h4>${r.name}</h4>
                    <p>${r.position}</p>
                </div>
                <div class="rca-stats">
                    <div class="rca-bar-bg"><div class="rca-bar-fg" style="width: ${r.percentage}%"></div></div>
                    <div class="rca-counts">
                        <strong>${r.voteCount} votes</strong>
                        <span>${r.percentage}%</span>
                    </div>
                </div>
            </div>
        `).join('');
    } catch(e) { showToast('Failed to load results', 'error'); }
}
