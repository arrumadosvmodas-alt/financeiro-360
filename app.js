/**
 * Financeiro 360 - Core Logic, State Management, and UI Renderers
 * Built following the Later Brand Guide principles.
 */

// --- STATE MANAGEMENT ---
let appState = {
  user: null, // Active user details
  onboardingData: {
    objective: 'control',
    riskProfile: 'moderado',
    hasDebt: false,
    income: 0,
    expenses: 0,
    reserveMonths: 6,
    retirementAge: 65,
    retirementIncome: 0
  },
  transactions: [],
  fuelLogs: [],
  currentTxType: 'expense', // 'expense' or 'income'
  activeView: 'auth', // 'auth', 'onboarding', 'app'
  activeSubView: 'dashboard' // 'dashboard', 'transactions', 'fuel', 'investments', 'reports'
};

// LocalStorage helpers to simulate a DB persistence layer
function saveStateToStorage() {
  localStorage.setItem('f360_state', JSON.stringify(appState));
}

function loadStateFromStorage() {
  const stored = localStorage.getItem('f360_state');
  if (stored) {
    try {
      appState = JSON.parse(stored);
    } catch (e) {
      console.error("Error parsing stored state", e);
    }
  }
}

// --- DOM ELEMENTS ---
const viewAuth = document.getElementById('view-auth');
const viewOnboarding = document.getElementById('view-onboarding');
const viewApp = document.getElementById('view-app');

const authLoginContainer = document.getElementById('auth-login-container');
const authRegisterContainer = document.getElementById('auth-register-container');
const formLogin = document.getElementById('form-login');
const formRegister = document.getElementById('form-register');
const btnSwitchToRegister = document.getElementById('btn-switch-to-register');
const btnSwitchToLogin = document.getElementById('btn-switch-to-login');

// Onboarding Steps
const onbSteps = [
  document.getElementById('onb-step-1'),
  document.getElementById('onb-step-2'),
  document.getElementById('onb-step-3'),
  document.getElementById('onb-step-4'),
  document.getElementById('onb-step-5')
];
let currentOnbStep = 0;
const onbBtnBack = document.getElementById('onb-btn-back');
const onbBtnNext = document.getElementById('onb-btn-next');

// Sub views
const subViews = {
  dashboard: document.getElementById('sub-view-dashboard'),
  transactions: document.getElementById('sub-view-transactions'),
  fuel: document.getElementById('sub-view-fuel'),
  investments: document.getElementById('sub-view-investments'),
  reports: document.getElementById('sub-view-reports')
};

// Charts placeholder instances
let chartIncomeExpenses = null;
let chartSavingsEvolution = null;

// --- INITIALIZER ---
window.addEventListener('load', () => {
  loadStateFromStorage();
  
  // Set up date fields to default to today
  const today = new Date().toISOString().split('T')[0];
  if (document.getElementById('tx-date')) document.getElementById('tx-date').value = today;
  if (document.getElementById('fuel-date')) document.getElementById('fuel-date').value = today;

  // Initial routing view based on load
  if (appState.user) {
    if (appState.user.needsOnboarding) {
      switchView('onboarding');
    } else {
      switchView('app');
    }
  } else {
    switchView('auth');
  }

  setupEventListeners();
  updateUI();
});

// --- ROUTING & NAVIGATION ---
function switchView(targetView) {
  appState.activeView = targetView;
  
  viewAuth.classList.add('hidden');
  viewOnboarding.classList.add('hidden');
  viewApp.classList.add('hidden');

  if (targetView === 'auth') {
    viewAuth.classList.remove('hidden');
  } else if (targetView === 'onboarding') {
    viewOnboarding.classList.remove('hidden');
    currentOnbStep = 0;
    showOnbStep(0);
  } else if (targetView === 'app') {
    viewApp.classList.remove('hidden');
    switchSubView(appState.activeSubView);
  }
  saveStateToStorage();
}

function switchSubView(targetSubView) {
  appState.activeSubView = targetSubView;
  
  // Hide all sub views
  Object.keys(subViews).forEach(key => {
    subViews[key].classList.add('hidden');
  });
  
  // Show selected
  if (subViews[targetSubView]) {
    subViews[targetSubView].classList.remove('hidden');
  }

  // Update navigation button styles
  document.querySelectorAll('.nav-btn').forEach(btn => {
    const viewAttr = btn.getAttribute('data-view');
    if (viewAttr === targetSubView) {
      btn.classList.add('text-later-purple');
      btn.classList.remove('text-later-gray');
    } else {
      btn.classList.remove('text-later-purple');
      btn.classList.add('text-later-gray');
    }
  });

  if (targetSubView === 'reports') {
    // Need to trigger rendering of charts after view is unhidden
    renderCharts();
  }

  updateUI();
  saveStateToStorage();
}

// --- EVENT LISTENERS ---
function setupEventListeners() {
  // Switch login/register screens
  btnSwitchToRegister.addEventListener('click', () => {
    authLoginContainer.classList.add('hidden');
    authRegisterContainer.classList.remove('hidden');
  });

  btnSwitchToLogin.addEventListener('click', () => {
    authRegisterContainer.classList.add('hidden');
    authLoginContainer.classList.remove('hidden');
  });

  // Auth Submit Handlers
  formLogin.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value;
    const name = email.split('@')[0];
    appState.user = {
      email: email,
      name: name.charAt(0).toUpperCase() + name.slice(1),
      needsOnboarding: true
    };
    
    // Check if user already exists in simulated db
    const stored = localStorage.getItem('f360_state');
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed.user && parsed.user.email === email) {
        appState = parsed;
        appState.user.needsOnboarding = false;
        switchView('app');
        return;
      }
    }

    switchView('onboarding');
  });

  formRegister.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('reg-name').value;
    const email = document.getElementById('reg-email').value;
    
    appState.user = {
      name: name,
      email: email,
      needsOnboarding: true
    };
    switchView('onboarding');
  });

  // Logout
  document.getElementById('btn-logout').addEventListener('click', () => {
    appState.user = null;
    switchView('auth');
  });

  // Onboarding Objective Selection
  document.querySelectorAll('.onb-opt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-opt-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-later-lightpurple'));
      btn.classList.add('border-later-purple', 'bg-later-lightpurple');
      appState.onboardingData.objective = btn.getAttribute('data-val');
    });
  });

  // Onboarding Risk Selection
  document.querySelectorAll('.onb-risk-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-risk-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-later-lightpurple'));
      btn.classList.add('border-later-purple', 'bg-later-lightpurple');
      appState.onboardingData.riskProfile = btn.getAttribute('data-val');
    });
  });

  // Onboarding Debt Selection
  document.querySelectorAll('.onb-debt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-debt-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-later-lightpurple'));
      btn.classList.add('border-later-purple', 'bg-later-lightpurple');
      appState.onboardingData.hasDebt = btn.getAttribute('data-val') === 'true';
    });
  });

  // Onboarding Months selection
  document.querySelectorAll('.onb-months-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-months-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-later-lightpurple'));
      btn.classList.add('border-later-purple', 'bg-later-lightpurple');
      appState.onboardingData.reserveMonths = parseInt(btn.getAttribute('data-val'), 10);
    });
  });

  // Onboarding Navigation
  onbBtnNext.addEventListener('click', () => {
    if (currentOnbStep === 2) { // Step 3 - Income / Expenses inputs validation
      const inc = parseFloat(document.getElementById('onb-income').value) || 0;
      const exp = parseFloat(document.getElementById('onb-expenses').value) || 0;
      appState.onboardingData.income = inc;
      appState.onboardingData.expenses = exp;
    }
    if (currentOnbStep === 4) { // Step 5 - Retirement Inputs validation
      const age = parseInt(document.getElementById('onb-ret-age').value, 10) || 60;
      const value = parseFloat(document.getElementById('onb-ret-value').value) || 0;
      appState.onboardingData.retirementAge = age;
      appState.onboardingData.retirementIncome = value;
      
      // Save primary trans if empty to bootstrap app
      if (appState.transactions.length === 0 && appState.onboardingData.income > 0) {
        appState.transactions.push({
          id: Math.random().toString(36).substr(2, 9),
          description: 'Renda Mensal Declarada',
          amount: appState.onboardingData.income,
          category: 'receita',
          date: new Date().toISOString().split('T')[0]
        });
      }
      if (appState.transactions.length === 1 && appState.onboardingData.expenses > 0) {
        appState.transactions.push({
          id: Math.random().toString(36).substr(2, 9),
          description: 'Custo Fixo Declarado',
          amount: -appState.onboardingData.expenses,
          category: 'fixo',
          date: new Date().toISOString().split('T')[0]
        });
      }

      appState.user.needsOnboarding = false;
      switchView('app');
      return;
    }

    currentOnbStep++;
    showOnbStep(currentOnbStep);
  });

  onbBtnBack.addEventListener('click', () => {
    if (currentOnbStep > 0) {
      currentOnbStep--;
      showOnbStep(currentOnbStep);
    }
  });

  // App Bottom Navigation Bar
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchSubView(btn.getAttribute('data-view'));
    });
  });

  // Add Transaction Form
  const btnTxTabExpense = document.getElementById('btn-tx-tab-expense');
  const btnTxTabIncome = document.getElementById('btn-tx-tab-income');
  const formAddTransaction = document.getElementById('form-add-transaction');

  btnTxTabExpense.addEventListener('click', () => {
    appState.currentTxType = 'expense';
    btnTxTabExpense.className = "flex-1 py-3 text-sm font-bold text-center rounded-xl bg-later-purple text-white transition-all";
    btnTxTabIncome.className = "flex-1 py-3 text-sm font-bold text-center rounded-xl text-later-gray hover:bg-slate-50 transition-all";
    document.getElementById('tx-category-box').classList.remove('hidden');
  });

  btnTxTabIncome.addEventListener('click', () => {
    appState.currentTxType = 'income';
    btnTxTabIncome.className = "flex-1 py-3 text-sm font-bold text-center rounded-xl bg-later-purple text-white transition-all";
    btnTxTabExpense.className = "flex-1 py-3 text-sm font-bold text-center rounded-xl text-later-gray hover:bg-slate-50 transition-all";
    document.getElementById('tx-category-box').classList.add('hidden');
  });

  formAddTransaction.addEventListener('submit', (e) => {
    e.preventDefault();
    const desc = document.getElementById('tx-description').value;
    let amt = parseFloat(document.getElementById('tx-amount').value);
    const date = document.getElementById('tx-date').value;
    let cat = 'receita';

    if (appState.currentTxType === 'expense') {
      amt = -Math.abs(amt);
      cat = document.getElementById('tx-category').value;
    }

    appState.transactions.unshift({
      id: Math.random().toString(36).substr(2, 9),
      description: desc,
      amount: amt,
      category: cat,
      date: date
    });

    formAddTransaction.reset();
    document.getElementById('tx-date').value = new Date().toISOString().split('T')[0];
    updateUI();
    saveStateToStorage();
  });

  // Add Fuel Form
  const formAddFuel = document.getElementById('form-add-fuel');
  formAddFuel.addEventListener('submit', (e) => {
    e.preventDefault();
    const type = document.getElementById('fuel-type').value;
    const date = document.getElementById('fuel-date').value;
    const spent = parseFloat(document.getElementById('fuel-total').value);
    const units = parseFloat(document.getElementById('fuel-units').value);
    const odom = parseFloat(document.getElementById('fuel-odometer').value) || null;

    appState.fuelLogs.unshift({
      id: Math.random().toString(36).substr(2, 9),
      date,
      type,
      spent,
      units,
      odometer: odom
    });

    // Also register as expense (Category: variable/transport)
    appState.transactions.unshift({
      id: Math.random().toString(36).substr(2, 9),
      description: `Abastecimento: ${type.toUpperCase()}`,
      amount: -spent,
      category: 'variavel',
      date: date
    });

    formAddFuel.reset();
    document.getElementById('fuel-date').value = new Date().toISOString().split('T')[0];
    updateUI();
    saveStateToStorage();
  });

  // Edit goals in investment tab
  document.getElementById('btn-edit-goals').addEventListener('click', () => {
    appState.user.needsOnboarding = true;
    switchView('onboarding');
  });

  // Simulator Inputs change
  document.getElementById('sim-monthly-save').addEventListener('input', runFutureSimulation);
  document.getElementById('sim-interest').addEventListener('input', runFutureSimulation);
}

// --- ONBOARDING LOGIC ---
function showOnbStep(stepIndex) {
  onbSteps.forEach((step, idx) => {
    if (idx === stepIndex) {
      step.classList.remove('hidden');
    } else {
      step.classList.add('hidden');
    }
  });

  // Control button visibilities
  if (stepIndex === 0) {
    onbBtnBack.classList.add('hidden');
  } else {
    onbBtnBack.classList.remove('hidden');
  }

  if (stepIndex === onbSteps.length - 1) {
    onbBtnNext.innerText = "Finalizar Plano";
  } else {
    onbBtnNext.innerText = "Avançar";
  }
}

// --- UI UPDATERS & CALCULATORS ---
function updateUI() {
  if (!appState.user) return;

  // Header
  document.getElementById('header-user-name').innerText = `Olá, ${appState.user.name.split(' ')[0]}`;

  // Calculations: Balance, income, expenses
  let totalIncome = 0;
  let totalExpense = 0;
  let fixedExpense = 0;
  let variableExpense = 0;
  let investmentExpense = 0;

  appState.transactions.forEach(tx => {
    if (tx.amount > 0) {
      totalIncome += tx.amount;
    } else {
      totalExpense += Math.abs(tx.amount);
      if (tx.category === 'fixo') fixedExpense += Math.abs(tx.amount);
      if (tx.category === 'variavel') variableExpense += Math.abs(tx.amount);
      if (tx.category === 'investimento') investmentExpense += Math.abs(tx.amount);
    }
  });

  const balance = totalIncome - totalExpense;

  // Update elements
  document.getElementById('dash-balance').innerText = formatCurrency(balance);
  document.getElementById('dash-income').innerText = `+ ${formatCurrency(totalIncome)}`;
  document.getElementById('dash-expenses').innerText = `- ${formatCurrency(totalExpense)}`;

  // Update rule indicators
  const fixedPct = totalIncome > 0 ? (fixedExpense / totalIncome) * 100 : 0;
  const varPct = totalIncome > 0 ? (variableExpense / totalIncome) * 100 : 0;
  const invPct = totalIncome > 0 ? (investmentExpense / totalIncome) * 100 : 0;

  document.getElementById('rule-fixed-bar').style.width = `${Math.min(fixedPct, 100)}%`;
  document.getElementById('rule-var-bar').style.width = `${Math.min(varPct, 100)}%`;
  document.getElementById('rule-inv-bar').style.width = `${Math.min(invPct, 100)}%`;

  document.getElementById('rule-fixed-lbl').innerText = `${fixedPct.toFixed(0)}% (${formatCurrency(fixedExpense)})`;
  document.getElementById('rule-variable-lbl').innerText = `${varPct.toFixed(0)}% (${formatCurrency(variableExpense)})`;
  document.getElementById('rule-invest-lbl').innerText = `${invPct.toFixed(0)}% (${formatCurrency(investmentExpense)})`;

  // Recommendations and onboarding tips
  let tipText = "Siga a regra 50/30/20: gaste até 50% da renda com custos fixos essenciais e dedique 20% para sua reserva de valor ou investimentos.";
  if (appState.onboardingData.hasDebt) {
    tipText = "Atenção: Identificamos dívidas ativas. Recomendamos priorizar a renegociação e quitação das mesmas usando seus recursos de despesas variáveis e investimentos temporariamente.";
  } else if (appState.onboardingData.objective === 'reserve') {
    const targetReserve = appState.onboardingData.expenses * appState.onboardingData.reserveMonths;
    tipText = `Seu foco principal é construir sua reserva de valor. Sua meta é atingir ${formatCurrency(targetReserve)} (equivalente a ${appState.onboardingData.reserveMonths} meses de custo fixo).`;
  } else if (appState.onboardingData.objective === 'retirement') {
    tipText = `Planejamento de Aposentadoria ativo! Verifique a aba de Metas para acompanhar sua evolução de acúmulo de longo prazo com juros compostos.`;
  }
  document.getElementById('dashboard-plan-tip').innerText = tipText;

  // Build Transaction History List
  const txHistoryList = document.getElementById('tx-history-list');
  txHistoryList.innerHTML = '';
  if (appState.transactions.length === 0) {
    txHistoryList.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhuma transação cadastrada.</p>';
  } else {
    appState.transactions.slice(0, 10).forEach(tx => {
      const isIncome = tx.amount > 0;
      const color = isIncome ? 'text-teal-500' : 'text-later-navy';
      const icon = isIncome ? 'fa-arrow-trend-up text-teal-400 bg-teal-50' : 'fa-arrow-trend-down text-later-pink bg-pink-50';
      const catText = tx.category === 'fixo' ? 'Custo Fixo' : tx.category === 'variavel' ? 'Gasto Variável' : tx.category === 'investimento' ? 'Investimento' : 'Receita';

      const row = document.createElement('div');
      row.className = "bg-white p-4 rounded-2xl border border-slate-100 flex justify-between items-center";
      row.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="w-10 h-10 rounded-xl flex items-center justify-center ${isIncome ? 'bg-teal-50' : 'bg-pink-50'} text-sm"><i class="fa-solid ${icon}"></i></span>
          <div>
            <p class="text-sm font-bold text-later-navy">${tx.description}</p>
            <p class="text-[10px] text-later-gray">${formatDate(tx.date)} • ${catText}</p>
          </div>
        </div>
        <span class="text-sm font-extrabold ${color}">${isIncome ? '+' : '-'} ${formatCurrency(Math.abs(tx.amount))}</span>
      `;
      txHistoryList.appendChild(row);
    });
  }

  // Fuel / Transport tab calculations
  let fuelTotalSpent = 0;
  let totalUnits = 0;
  appState.fuelLogs.forEach(log => {
    fuelTotalSpent += log.spent;
    totalUnits += log.units;
  });

  document.getElementById('fuel-monthly-total').innerText = formatCurrency(fuelTotalSpent);
  const avgCost = totalUnits > 0 ? fuelTotalSpent / totalUnits : 0;
  document.getElementById('fuel-average-cost').innerText = `${formatCurrency(avgCost)}/${totalUnits > 0 && appState.fuelLogs[0]?.type === 'energia' ? 'kW' : 'L'}`;

  const fuelList = document.getElementById('fuel-history-list');
  fuelList.innerHTML = '';
  if (appState.fuelLogs.length === 0) {
    fuelList.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhum abastecimento cadastrado.</p>';
  } else {
    appState.fuelLogs.forEach(log => {
      const typeText = log.type === 'energia' ? 'Elétrico (kW)' : log.type === 'gasolina' ? 'Gasolina' : 'Álcool';
      const indicatorText = log.odometer ? `${log.odometer} Km` : `${log.units.toFixed(1)} ${log.type === 'energia' ? 'kW' : 'L'}`;
      const rendimentoText = log.odometer ? `• Custo/Km: ${formatCurrency(log.spent / log.units)}` : `• Rendimento: ${(log.spent/log.units).toFixed(2)} R$/unid.`;

      const row = document.createElement('div');
      row.className = "bg-white p-4 rounded-2xl border border-slate-100 flex justify-between items-center";
      row.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="w-10 h-10 rounded-xl bg-purple-50 text-later-purple flex items-center justify-center"><i class="fa-solid fa-gas-pump"></i></span>
          <div>
            <p class="text-sm font-bold text-later-navy">${typeText} • ${indicatorText}</p>
            <p class="text-[10px] text-later-gray">${formatDate(log.date)} ${rendimentoText}</p>
          </div>
        </div>
        <span class="text-sm font-extrabold text-later-navy">${formatCurrency(log.spent)}</span>
      `;
      fuelList.appendChild(row);
    });
  }

  // Retirement display values
  document.getElementById('target-age-display').innerText = `${appState.onboardingData.retirementAge} anos`;
  document.getElementById('target-value-display').innerText = formatCurrency(appState.onboardingData.retirementIncome);
  
  // Real interest rate estimated at 6% real (above inflation)
  const realInterestRate = 0.06;
  const neededPatrimony = (appState.onboardingData.retirementIncome * 12) / realInterestRate;
  document.getElementById('retirement-needed-patrimony').innerText = formatCurrency(neededPatrimony);

  runFutureSimulation();
}

// Compound Interest Simulator
function runFutureSimulation() {
  const saveAmount = parseFloat(document.getElementById('sim-monthly-save').value) || 0;
  const interestAnnual = parseFloat(document.getElementById('sim-interest').value) || 0;
  const monthlyRate = Math.pow(1 + interestAnnual / 100, 1 / 12) - 1;

  const calculateFutureValue = (months) => {
    let fv = 0;
    for (let i = 0; i < months; i++) {
      fv = (fv + saveAmount) * (1 + monthlyRate);
    }
    return fv;
  };

  document.getElementById('sim-10y').innerText = formatCurrency(calculateFutureValue(10 * 12));
  document.getElementById('sim-15y').innerText = formatCurrency(calculateFutureValue(15 * 12));
  document.getElementById('sim-20y').innerText = formatCurrency(calculateFutureValue(20 * 12));
}

// --- RENDER DYNAMIC CHARTS (CHART.JS) ---
function renderCharts() {
  const ctx1 = document.getElementById('chart-income-expenses').getContext('2d');
  const ctx2 = document.getElementById('chart-savings-evolution').getContext('2d');

  // Ganhos vs Gastos calculation
  let totalIncome = 0;
  let fixed = 0;
  let variable = 0;
  let investment = 0;

  appState.transactions.forEach(t => {
    if (t.amount > 0) totalIncome += t.amount;
    else {
      if (t.category === 'fixo') fixed += Math.abs(t.amount);
      else if (t.category === 'variavel') variable += Math.abs(t.amount);
      else if (t.category === 'investimento') investment += Math.abs(t.amount);
    }
  });

  // Destroy previous instances to avoid rendering overlap
  if (chartIncomeExpenses) chartIncomeExpenses.destroy();
  if (chartSavingsEvolution) chartSavingsEvolution.destroy();

  // Color theme inspired by Later Guide
  chartIncomeExpenses = new Chart(ctx1, {
    type: 'doughnut',
    data: {
      labels: ['Ganhos', 'Gasto Fixo', 'Gasto Variável', 'Investidos'],
      datasets: [{
        data: [totalIncome, fixed, variable, investment],
        backgroundColor: ['#00F2FE', '#5B4EFB', '#FF4E88', '#F5F4FF'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: { font: { family: 'Inter', size: 11 } }
        }
      }
    }
  });

  // Future projection curve chart for context
  const years = [1, 3, 5, 10, 15, 20];
  const monthlyRate = 0.08 / 12; // 8% average return
  const monthlySave = Math.max(investment, 300); // simulation baseline
  
  const projectionData = years.map(y => {
    let fv = 0;
    const months = y * 12;
    for (let i = 0; i < months; i++) {
      fv = (fv + monthlySave) * (1 + monthlyRate);
    }
    return Math.round(fv);
  });

  chartSavingsEvolution = new Chart(ctx2, {
    type: 'line',
    data: {
      labels: ['1 Ano', '3 Anos', '5 Anos', '10 Anos', '15 Anos', '20 Anos'],
      datasets: [{
        label: `Projeção acumulada guardando R$ ${monthlySave.toFixed(0)}/mês`,
        data: projectionData,
        borderColor: '#5B4EFB',
        backgroundColor: 'rgba(91, 78, 251, 0.1)',
        fill: true,
        tension: 0.4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        y: {
          ticks: {
            callback: value => 'R$ ' + value.toLocaleString('pt-BR')
          }
        }
      }
    }
  });
}

// --- UTILITY FORMATTERS ---
function formatCurrency(val) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val);
}

function formatDate(dateStr) {
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateStr;
}
