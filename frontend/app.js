const app = document.getElementById('app');
let state = { tab: null, error: null };

function statusClass(s) { return 'status-' + s.replace(/ /g, ''); }
function fmtMoney(n) { return `Rs. ${Number(n).toFixed(2)}`; }
function fmtDate(s) { return s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString() : '-'; }

async function render() {
  app.innerHTML = '';
  if (!Api.token) return renderAuth();
  return renderShell();
}

// ---------------- AUTH ----------------
function renderAuth() {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="topbar"><div class="brand">Last<span>Mile</span> Tracker</div></div>
    <div class="card" style="max-width:420px;margin:60px auto;">
      <div class="tabs">
        <button id="tabLogin" class="active">Login</button>
        <button id="tabRegister">Register (Customer)</button>
      </div>
      <div id="authForm"></div>
      <div class="error" id="authError" style="display:none;"></div>
    </div>
    <p class="muted" style="text-align:center">Demo logins: admin@lastmile.test / Admin@123 · ravi.agent@lastmile.test / Agent@123 · customer@lastmile.test / Customer@123 (password for all: see seed script)</p>
  `;
  app.appendChild(wrap);
  let mode = 'login';
  function paint() {
    document.getElementById('tabLogin').classList.toggle('active', mode === 'login');
    document.getElementById('tabRegister').classList.toggle('active', mode === 'register');
    const f = document.getElementById('authForm');
    if (mode === 'login') {
      f.innerHTML = `
        <label>Email</label><input id="email" type="email" />
        <label style="margin-top:10px;">Password</label><input id="password" type="password" />
        <button id="submitBtn" style="margin-top:14px;width:100%;">Log in</button>`;
    } else {
      f.innerHTML = `
        <label>Name</label><input id="name" />
        <label style="margin-top:10px;">Email</label><input id="email" type="email" />
        <label style="margin-top:10px;">Phone</label><input id="phone" />
        <label style="margin-top:10px;">Password</label><input id="password" type="password" />
        <button id="submitBtn" style="margin-top:14px;width:100%;">Create account</button>`;
    }
    document.getElementById('submitBtn').onclick = submit;
  }
  async function submit() {
    const errEl = document.getElementById('authError');
    errEl.style.display = 'none';
    try {
      const email = document.getElementById('email').value.trim();
      const password = document.getElementById('password').value;
      let res;
      if (mode === 'login') {
        res = await Api.post('/auth/login', { email, password });
      } else {
        const name = document.getElementById('name').value.trim();
        const phone = document.getElementById('phone').value.trim();
        res = await Api.post('/auth/register', { name, email, password, phone });
      }
      Api.setSession(res.token, res.user);
      render();
    } catch (e) {
      errEl.textContent = e.message;
      errEl.style.display = 'block';
    }
  }
  document.getElementById('tabLogin').onclick = () => { mode = 'login'; paint(); };
  document.getElementById('tabRegister').onclick = () => { mode = 'register'; paint(); };
  paint();
}

// ---------------- SHELL ----------------
function renderShell() {
  const role = Api.user.role;
  const tabs = role === 'admin'
    ? [['orders', 'Orders'], ['config', 'Zones & Rates'], ['agents', 'Agents']]
    : role === 'agent'
    ? [['orders', 'My Deliveries']]
    : [['neworder', 'New Order'], ['orders', 'My Orders']];

  if (!state.tab) state.tab = tabs[0][0];

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="topbar">
      <div class="brand">Last<span>Mile</span> Tracker</div>
      <div class="userbox">
        <span>${Api.user.name}</span>
        <span class="badge">${role}</span>
        <button class="secondary small" id="logoutBtn">Log out</button>
      </div>
    </div>
    <div class="tabs" id="tabs"></div>
    <div id="content"></div>
  `;
  app.appendChild(wrap);
  document.getElementById('logoutBtn').onclick = () => { Api.clearSession(); render(); };

  const tabsEl = document.getElementById('tabs');
  tabs.forEach(([key, label]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = state.tab === key ? 'active' : '';
    b.onclick = () => { state.tab = key; render(); };
    tabsEl.appendChild(b);
  });

  const content = document.getElementById('content');
  if (state.tab === 'neworder') renderNewOrder(content);
  else if (state.tab === 'orders') renderOrders(content, role);
  else if (state.tab === 'config') renderConfig(content);
  else if (state.tab === 'agents') renderAgents(content);
}

// ---------------- CUSTOMER: NEW ORDER ----------------
function renderNewOrder(content) {
  content.innerHTML = `
    <div class="card">
      <h2>Create Delivery Order</h2>
      <div class="grid cols-2">
        <div><label>Pickup Address</label><input id="pickup_address" placeholder="House/street, area" /></div>
        <div><label>Pickup Pincode</label><input id="pickup_pincode" placeholder="e.g. 122001" /></div>
        <div><label>Drop Address</label><input id="drop_address" placeholder="House/street, area" /></div>
        <div><label>Drop Pincode</label><input id="drop_pincode" placeholder="e.g. 110017" /></div>
        <div><label>Length (cm)</label><input id="length_cm" type="number" min="0" /></div>
        <div><label>Breadth (cm)</label><input id="breadth_cm" type="number" min="0" /></div>
        <div><label>Height (cm)</label><input id="height_cm" type="number" min="0" /></div>
        <div><label>Actual Weight (kg)</label><input id="actual_weight_kg" type="number" min="0" step="0.01" /></div>
        <div><label>Order Type</label><select id="order_type"><option>B2C</option><option>B2B</option></select></div>
        <div><label>Payment Type</label><select id="payment_type"><option>Prepaid</option><option>COD</option></select></div>
      </div>
      <div class="row" style="margin-top:14px;">
        <button id="quoteBtn" class="secondary">Get Quote</button>
        <button id="confirmBtn" disabled>Confirm Order</button>
      </div>
      <div id="quoteResult"></div>
      <div class="error" id="orderError" style="display:none;"></div>
      <div class="success" id="orderSuccess" style="display:none;"></div>
    </div>
  `;

  function collect() {
    return {
      pickup_address: val('pickup_address'), pickup_pincode: val('pickup_pincode'),
      drop_address: val('drop_address'), drop_pincode: val('drop_pincode'),
      length_cm: val('length_cm'), breadth_cm: val('breadth_cm'), height_cm: val('height_cm'),
      actual_weight_kg: val('actual_weight_kg'),
      order_type: val('order_type'), payment_type: val('payment_type'),
    };
  }
  function val(id) { return document.getElementById(id).value; }

  let lastQuote = null;
  document.getElementById('quoteBtn').onclick = async () => {
    const errEl = document.getElementById('orderError');
    errEl.style.display = 'none';
    try {
      const body = collect();
      const q = await Api.post('/orders/quote', body);
      lastQuote = q;
      document.getElementById('quoteResult').innerHTML = `
        <div class="quote-box">
          <div class="line"><span>Volumetric weight</span><span>${q.volumetricWeightKg} kg</span></div>
          <div class="line"><span>Billed weight (higher of actual/volumetric)</span><span>${q.billedWeightKg} kg</span></div>
          <div class="line"><span>Base charge</span><span>${fmtMoney(q.baseCharge)}</span></div>
          <div class="line"><span>Weight charge</span><span>${fmtMoney(q.weightCharge)}</span></div>
          <div class="line"><span>COD surcharge</span><span>${fmtMoney(q.codSurcharge)}</span></div>
          <div class="line total"><span>Total</span><span>${fmtMoney(q.totalCharge)}</span></div>
        </div>`;
      document.getElementById('confirmBtn').disabled = false;
    } catch (e) {
      errEl.textContent = e.message;
      errEl.style.display = 'block';
      document.getElementById('confirmBtn').disabled = true;
    }
  };

  document.getElementById('confirmBtn').onclick = async () => {
    const errEl = document.getElementById('orderError');
    const okEl = document.getElementById('orderSuccess');
    errEl.style.display = 'none'; okEl.style.display = 'none';
    try {
      const order = await Api.post('/orders', collect());
      okEl.textContent = `Order ${order.order_number} created! Total charge: ${fmtMoney(order.total_charge)}.`;
      okEl.style.display = 'block';
      document.getElementById('confirmBtn').disabled = true;
    } catch (e) {
      errEl.textContent = e.message;
      errEl.style.display = 'block';
    }
  };
}

// ---------------- ORDERS LIST (role-aware) ----------------
async function renderOrders(content, role) {
  content.innerHTML = `<div class="card"><h2>Loading...</h2></div>`;
  try {
    let orders;
    let filtersHtml = '';
    if (role === 'customer') {
      orders = await Api.get('/orders/mine');
    } else if (role === 'agent') {
      orders = await Api.get('/orders/assigned-to-me');
    } else {
      orders = await Api.get('/admin/orders');
      filtersHtml = `
        <div class="row" style="margin-bottom:14px;">
          <select id="filterStatus"><option value="">All statuses</option>
            ${['Created','Assigned','Picked Up','In Transit','Out for Delivery','Delivered','Failed','Rescheduled','Cancelled'].map(s => `<option>${s}</option>`).join('')}
          </select>
          <button id="applyFilter" class="secondary small">Filter</button>
        </div>`;
    }

    content.innerHTML = `
      <div class="card">
        <div class="flex-between"><h2>${role === 'admin' ? 'All Orders' : role === 'agent' ? 'My Deliveries' : 'My Orders'}</h2></div>
        ${filtersHtml}
        <div id="ordersTableWrap"></div>
      </div>
      <div id="orderDetail"></div>
    `;
    paintOrdersTable(orders, role);

    if (role === 'admin') {
      document.getElementById('applyFilter').onclick = async () => {
        const status = document.getElementById('filterStatus').value;
        const data = await Api.get(`/admin/orders${status ? '?status=' + encodeURIComponent(status) : ''}`);
        paintOrdersTable(data, role);
      };
    }
  } catch (e) {
    content.innerHTML = `<div class="card error">${e.message}</div>`;
  }
}

function paintOrdersTable(orders, role) {
  const wrap = document.getElementById('ordersTableWrap');
  if (!orders.length) { wrap.innerHTML = `<p class="muted">No orders yet.</p>`; return; }
  wrap.innerHTML = `
    <table>
      <thead><tr><th>Order #</th>${role !== 'customer' ? '<th>Customer</th>' : ''}<th>Type</th><th>Payment</th><th>Total</th><th>Status</th><th></th></tr></thead>
      <tbody>
        ${orders.map(o => `
          <tr>
            <td>${o.order_number}</td>
            ${role !== 'customer' ? `<td>${o.customer_name || ''}</td>` : ''}
            <td>${o.order_type}</td>
            <td>${o.payment_type}</td>
            <td>${fmtMoney(o.total_charge)}</td>
            <td><span class="status-pill ${statusClass(o.status)}">${o.status}</span></td>
            <td><button class="secondary small" data-view="${o.id}">View</button></td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
  wrap.querySelectorAll('[data-view]').forEach(btn => {
    btn.onclick = () => renderOrderDetail(btn.getAttribute('data-view'), role);
  });
}

// ---------------- ORDER DETAIL / TRACKING ----------------
async function renderOrderDetail(id, role) {
  const target = document.getElementById('orderDetail');
  target.innerHTML = `<div class="card">Loading order...</div>`;
  try {
    const o = await Api.get(`/orders/${id}`);
    let actions = '';

    if (role === 'admin') {
      actions += `
        <div class="card">
          <h3>Admin Actions</h3>
          <div class="row">
            <button id="autoAssignBtn" class="secondary small" ${['Created','Rescheduled'].includes(o.status) ? '' : 'disabled'}>Auto-assign Agent</button>
            <select id="overrideStatus">
              ${['Created','Assigned','Picked Up','In Transit','Out for Delivery','Delivered','Failed','Rescheduled','Cancelled'].map(s => `<option ${s===o.status?'selected':''}>${s}</option>`).join('')}
            </select>
            <button id="overrideBtn" class="secondary small">Override Status</button>
          </div>
          <div class="error" id="adminActionError" style="display:none;"></div>
        </div>`;
    }
    if (role === 'agent') {
      const allowed = { 'Assigned': ['Picked Up'], 'Picked Up': ['In Transit', 'Failed'], 'In Transit': ['Out for Delivery', 'Failed'], 'Out for Delivery': ['Delivered', 'Failed'] }[o.status] || [];
      if (allowed.length) {
        actions += `
          <div class="card">
            <h3>Update Status</h3>
            <div class="row">${allowed.map(s => `<button class="small" data-status="${s}">${s}</button>`).join('')}</div>
            <div class="error" id="agentActionError" style="display:none;"></div>
          </div>`;
      }
    }
    if (role === 'customer' && o.status === 'Failed') {
      actions += `
        <div class="card">
          <h3>Reschedule Delivery</h3>
          <div class="row">
            <input id="rescheduleDate" type="date" />
            <button id="rescheduleBtn" class="small">Reschedule</button>
          </div>
          <div class="error" id="rescheduleError" style="display:none;"></div>
        </div>`;
    }

    target.innerHTML = `
      <div class="card">
        <div class="flex-between">
          <h2>Order ${o.order_number}</h2>
          <span class="status-pill ${statusClass(o.status)}">${o.status}</span>
        </div>
        <div class="grid cols-2" style="margin-top:10px;">
          <div class="muted">Pickup: ${o.pickup_address} (${o.pickup_pincode || 'n/a'})</div>
          <div class="muted">Drop: ${o.drop_address} (${o.drop_pincode || 'n/a'})</div>
          <div class="muted">Type: ${o.order_type} · ${o.payment_type}</div>
          <div class="muted">Billed weight: ${o.billed_weight_kg} kg</div>
          <div class="muted">Total charge: ${fmtMoney(o.total_charge)}</div>
          <div class="muted">Scheduled: ${o.scheduled_date || '-'}</div>
        </div>
      </div>
      ${actions}
      <div class="card">
        <h3>Tracking Timeline</h3>
        <ul class="timeline">
          ${o.history.map(h => `<li><strong>${h.status}</strong><div class="muted">${fmtDate(h.created_at)} ${h.note ? '· ' + h.note : ''}</div></li>`).join('')}
        </ul>
      </div>
    `;

    if (role === 'admin') {
      document.getElementById('autoAssignBtn').onclick = async () => {
        try { await Api.post(`/orders/${id}/assign`, {}); renderOrderDetail(id, role); }
        catch (e) { showErr('adminActionError', e.message); }
      };
      document.getElementById('overrideBtn').onclick = async () => {
        try {
          const status = document.getElementById('overrideStatus').value;
          await Api.post(`/orders/${id}/status`, { status });
          renderOrderDetail(id, role);
        } catch (e) { showErr('adminActionError', e.message); }
      };
    }
    if (role === 'agent') {
      target.querySelectorAll('[data-status]').forEach(btn => {
        btn.onclick = async () => {
          try { await Api.post(`/orders/${id}/status`, { status: btn.getAttribute('data-status') }); renderOrderDetail(id, role); }
          catch (e) { showErr('agentActionError', e.message); }
        };
      });
    }
    if (role === 'customer' && document.getElementById('rescheduleBtn')) {
      document.getElementById('rescheduleBtn').onclick = async () => {
        try {
          const new_scheduled_date = document.getElementById('rescheduleDate').value;
          await Api.post(`/orders/${id}/reschedule`, { new_scheduled_date });
          renderOrderDetail(id, role);
        } catch (e) { showErr('rescheduleError', e.message); }
      };
    }
  } catch (e) {
    target.innerHTML = `<div class="card error">${e.message}</div>`;
  }
}
function showErr(id, msg) { const el = document.getElementById(id); el.textContent = msg; el.style.display = 'block'; }

// ---------------- ADMIN: ZONES & RATES ----------------
async function renderConfig(content) {
  content.innerHTML = `<div class="card">Loading...</div>`;
  const [zones, zoneAreas, rateCards, cod] = await Promise.all([
    Api.get('/admin/zones'), Api.get('/admin/zone-areas'), Api.get('/admin/rate-cards'), Api.get('/admin/cod-surcharges'),
  ]);

  content.innerHTML = `
    <div class="card">
      <h2>Zones</h2>
      <table><thead><tr><th>Name</th></tr></thead><tbody>
        ${zones.map(z => `<tr><td>${z.name}</td></tr>`).join('')}
      </tbody></table>
      <div class="row" style="margin-top:10px;">
        <input id="newZoneName" placeholder="New zone name" />
        <button id="addZoneBtn" class="small">Add Zone</button>
      </div>
    </div>

    <div class="card">
      <h2>Pincode / Area &rarr; Zone Mapping</h2>
      <table><thead><tr><th>Pincode</th><th>Area</th><th>Zone</th></tr></thead><tbody>
        ${zoneAreas.map(a => `<tr><td>${a.pincode || '-'}</td><td>${a.area_name || '-'}</td><td>${a.zone_name}</td></tr>`).join('')}
      </tbody></table>
      <div class="grid cols-3" style="margin-top:10px;">
        <input id="newPincode" placeholder="Pincode (optional)" />
        <input id="newAreaName" placeholder="Area name (optional)" />
        <select id="newAreaZone">${zones.map(z => `<option value="${z.id}">${z.name}</option>`).join('')}</select>
      </div>
      <button id="addAreaBtn" class="small" style="margin-top:10px;">Map Area to Zone</button>
    </div>

    <div class="card">
      <h2>Rate Cards</h2>
      <table><thead><tr><th>Type</th><th>Scope</th><th>From</th><th>To</th><th>Base</th><th>Per kg</th><th>Default</th></tr></thead><tbody>
        ${rateCards.map(r => `<tr><td>${r.order_type}</td><td>${r.scope}</td><td>${r.zone_from_name || '-'}</td><td>${r.zone_to_name || '-'}</td><td>${fmtMoney(r.base_charge)}</td><td>${fmtMoney(r.per_kg_rate)}</td><td>${r.is_default ? 'Yes' : '-'}</td></tr>`).join('')}
      </tbody></table>
      <h3 style="margin-top:16px;">Add Rate Card</h3>
      <div class="grid cols-3">
        <div><label>Order Type</label><select id="rcType"><option>B2C</option><option>B2B</option></select></div>
        <div><label>Scope</label><select id="rcScope"><option value="intra">Intra-zone</option><option value="inter">Inter-zone</option></select></div>
        <div><label>Default inter-zone fallback?</label><select id="rcDefault"><option value="">No</option><option value="1">Yes</option></select></div>
        <div><label>Zone From</label><select id="rcFrom">${zones.map(z => `<option value="${z.id}">${z.name}</option>`).join('')}</select></div>
        <div><label>Zone To (inter only)</label><select id="rcTo">${zones.map(z => `<option value="${z.id}">${z.name}</option>`).join('')}</select></div>
        <div><label>Base Charge</label><input id="rcBase" type="number" /></div>
        <div><label>Per kg Rate</label><input id="rcPerKg" type="number" /></div>
      </div>
      <button id="addRateBtn" class="small" style="margin-top:10px;">Add Rate Card</button>
    </div>

    <div class="card">
      <h2>COD Surcharge</h2>
      <table><thead><tr><th>Order Type</th><th>Surcharge</th></tr></thead><tbody>
        ${cod.map(c => `<tr><td>${c.order_type}</td><td>${fmtMoney(c.surcharge_amount)}</td></tr>`).join('')}
      </tbody></table>
      <div class="row" style="margin-top:10px;">
        <select id="codType"><option>B2C</option><option>B2B</option></select>
        <input id="codAmount" type="number" placeholder="Amount" />
        <button id="setCodBtn" class="small">Set Surcharge</button>
      </div>
    </div>
    <div class="error" id="configError" style="display:none;"></div>
  `;

  document.getElementById('addZoneBtn').onclick = async () => {
    try { await Api.post('/admin/zones', { name: document.getElementById('newZoneName').value }); renderConfig(content); }
    catch (e) { showErr('configError', e.message); }
  };
  document.getElementById('addAreaBtn').onclick = async () => {
    try {
      await Api.post('/admin/zone-areas', {
        zone_id: Number(document.getElementById('newAreaZone').value),
        pincode: document.getElementById('newPincode').value || null,
        area_name: document.getElementById('newAreaName').value || null,
      });
      renderConfig(content);
    } catch (e) { showErr('configError', e.message); }
  };
  document.getElementById('addRateBtn').onclick = async () => {
    try {
      const scope = document.getElementById('rcScope').value;
      await Api.post('/admin/rate-cards', {
        order_type: document.getElementById('rcType').value,
        scope,
        zone_from_id: Number(document.getElementById('rcFrom').value),
        zone_to_id: scope === 'inter' ? Number(document.getElementById('rcTo').value) : undefined,
        base_charge: Number(document.getElementById('rcBase').value),
        per_kg_rate: Number(document.getElementById('rcPerKg').value),
        is_default: document.getElementById('rcDefault').value === '1',
      });
      renderConfig(content);
    } catch (e) { showErr('configError', e.message); }
  };
  document.getElementById('setCodBtn').onclick = async () => {
    try {
      const type = document.getElementById('codType').value;
      await Api.put(`/admin/cod-surcharges/${type}`, { surcharge_amount: Number(document.getElementById('codAmount').value) });
      renderConfig(content);
    } catch (e) { showErr('configError', e.message); }
  };
}

// ---------------- ADMIN: AGENTS ----------------
async function renderAgents(content) {
  content.innerHTML = `<div class="card">Loading...</div>`;
  const [agents, zones] = await Promise.all([Api.get('/admin/agents'), Api.get('/admin/zones')]);
  content.innerHTML = `
    <div class="card">
      <h2>Delivery Agents</h2>
      <table><thead><tr><th>Name</th><th>Email</th><th>Zone</th><th>Status</th></tr></thead><tbody>
        ${agents.map(a => `<tr><td>${a.name}</td><td>${a.email}</td><td>${a.zone_name || '-'}</td><td><span class="status-pill ${a.status === 'available' ? 'status-Delivered' : 'status-Failed'}">${a.status}</span></td></tr>`).join('')}
      </tbody></table>
      <h3 style="margin-top:16px;">Add Agent</h3>
      <div class="grid cols-2">
        <div><label>Name</label><input id="agName" /></div>
        <div><label>Email</label><input id="agEmail" /></div>
        <div><label>Phone</label><input id="agPhone" /></div>
        <div><label>Password</label><input id="agPassword" type="password" /></div>
        <div><label>Home Zone</label><select id="agZone">${zones.map(z => `<option value="${z.id}">${z.name}</option>`).join('')}</select></div>
      </div>
      <button id="addAgentBtn" class="small" style="margin-top:10px;">Add Agent</button>
      <div class="error" id="agentError" style="display:none;"></div>
    </div>
  `;
  document.getElementById('addAgentBtn').onclick = async () => {
    try {
      await Api.post('/admin/agents', {
        name: document.getElementById('agName').value,
        email: document.getElementById('agEmail').value,
        phone: document.getElementById('agPhone').value,
        password: document.getElementById('agPassword').value,
        zone_id: Number(document.getElementById('agZone').value),
      });
      renderAgents(content);
    } catch (e) { showErr('agentError', e.message); }
  };
}

render();
