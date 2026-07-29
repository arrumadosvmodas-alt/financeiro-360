/**
 * Financeiro 360 - Core Logic, State Management, and Supabase Database Integration
 * Built following the Later Brand Guide principles.
 */

// --- SUPABASE CONFIGURATION ---
// Configuração padrão. Você pode substituir as strings abaixo pelas suas chaves reais do Supabase.
// Se hospedado na Vercel/Railway, você também pode injetá-las em tempo de build, ou usar as do seu painel.
const SUPABASE_URL = window.env?.SUPABASE_URL || "https://kkqcmcproqwuzagjvzjs.supabase.co";
const SUPABASE_ANON_KEY = window.env?.SUPABASE_ANON_KEY || "sb_publishable_bWjPvESse0WKTFsobZ2j4w_CK23EDVp";

let supabaseClient = null;
try {
  if (supabase && SUPABASE_URL && SUPABASE_ANON_KEY) {
    supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  }
} catch (e) {
  console.warn("Supabase client não pôde ser inicializado. Usando modo de simulação LocalStorage.", e);
}

// --- STATE MANAGEMENT ---
let appState = {
  user: null, // Active user details from Supabase Auth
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

// LocalStorage fallback helpers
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
window.addEventListener('load', async () => {
  loadStateFromStorage();

  // Set up date fields to default to today
  const today = new Date().toISOString().split('T')[0];
  if (document.getElementById('tx-date')) document.getElementById('tx-date').value = today;
  if (document.getElementById('fuel-date')) document.getElementById('fuel-date').value = today;

  // Check active session from Supabase Auth if available
  if (supabaseClient) {
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (session) {
      appState.user = {
        id: session.user.id,
        email: session.user.email,
        name: session.user.user_metadata?.full_name || session.user.email.split('@')[0],
        needsOnboarding: false
      };

      // Load profile and user data from DB
      await fetchUserDataFromSupabase();
    }
  }

  // Initial routing view based on state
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

// --- DATA FETCH FROM SUPABASE ---
async function fetchUserDataFromSupabase() {
  if (!supabaseClient || !appState.user) return;

  try {
    // 1. Fetch Profile info (onboarding configuration)
    const { data: profile, error: pError } = await supabaseClient
      .from('profiles')
      .select('*')
      .eq('id', appState.user.id)
      .single();

    if (!pError && profile) {
      appState.onboardingData = {
        objective: profile.retirement_target_value ? 'retirement' : 'control',
        income: profile.retirement_target_value ? parseFloat(profile.retirement_target_value) : 0,
        retirementAge: profile.retirement_target_age || 65,
        retirementIncome: profile.retirement_target_value ? parseFloat(profile.retirement_target_value) : 0,
        // Mantém outros campos com valores padrão se não salvos
        riskProfile: appState.onboardingData.riskProfile,
        hasDebt: appState.onboardingData.hasDebt,
        expenses: appState.onboardingData.expenses,
        reserveMonths: appState.onboardingData.reserveMonths
      };
    } else if (pError && pError.code === 'PGRST116') {
      // Profile not found, needs onboarding
      appState.user.needsOnboarding = true;
    }

    // 2. Fetch Transactions
    const { data: txs, error: tError } = await supabaseClient
      .from('transactions')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('date', { ascending: false });

    if (!tError && txs) {
      appState.transactions = txs.map(t => ({
        id: t.id,
        description: t.description,
        amount: parseFloat(t.amount),
        category: t.category,
        date: t.date
      }));
    }

    // 3. Fetch Fuel Logs
    const { data: fuels, error: fError } = await supabaseClient
      .from('fuel_logs')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('date', { ascending: false });

    if (!fError && fuels) {
      appState.fuelLogs = fuels.map(f => ({
        id: f.id,
        date: f.date,
        type: f.fuel_type,
        spent: parseFloat(f.total_spent),
        units: parseFloat(f.units_filled),
        odometer: f.odometer
      }));
    }

  } catch (err) {
    console.error("Erro ao sincronizar dados com o Supabase", err);
  }
}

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
    renderCharts();
  }

  updateUI();
  saveStateToStorage();
}

// --- EVENT LISTENERS ---
function setupEventListeners() {
  btnSwitchToRegister.addEventListener('click', () => {
    authLoginContainer.classList.add('hidden');
    authRegisterContainer.classList.remove('hidden');
  });

  btnSwitchToLogin.addEventListener('click', () => {
    authRegisterContainer.classList.add('hidden');
    authLoginContainer.classList.remove('hidden');
  });

  // Auth Submit Handlers (Supabase Integrado)
  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;

    if (supabaseClient) {
      let data, error;
      try {
        ({ data, error } = await supabaseClient.auth.signInWithPassword({ email, password }));
      } catch (networkErr) {
        alert('Não foi possível conectar ao servidor. Verifique sua conexão com a internet e tente novamente.');
        return;
      }
      if (error) {
        alert(`Erro de login: ${error.message}`);
        return;
      }
      appState.user = {
        id: data.user.id,
        email: data.user.email,
        name: data.user.user_metadata?.full_name || email.split('@')[0],
        needsOnboarding: false
      };
      await fetchUserDataFromSupabase();
      switchView('app');
    } else {
      // Fallback
      appState.user = { email, name: email.split('@')[0], needsOnboarding: true };
      switchView('onboarding');
    }
  });

  formRegister.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('reg-name').value;
    const cpf = document.getElementById('reg-cpf').value;
    const birth = document.getElementById('reg-birth').value;
    const email = document.getElementById('reg-email').value;
    const password = document.getElementById('reg-password').value;

    if (supabaseClient) {
      let data, error;
      try {
        ({ data, error } = await supabaseClient.auth.signUp({
          email,
          password,
          options: {
            data: {
              full_name: name,
              cpf: cpf,
              birth_date: birth
            }
          }
        }));
      } catch (networkErr) {
        alert('Não foi possível conectar ao servidor. Verifique sua conexão com a internet e tente novamente.');
        return;
      }
      if (error) {
        alert(`Erro no cadastro: ${error.message}`);
        return;
      }

      if (!data.session) {
        // Projeto exige confirmação de e-mail: ainda não há sessão autenticada,
        // então não é possível gravar em profiles/transactions (bloqueado por RLS).
        alert('Conta criada! Verifique seu e-mail para confirmar o cadastro antes de fazer login.');
        authRegisterContainer.classList.add('hidden');
        authLoginContainer.classList.remove('hidden');
        formRegister.reset();
        return;
      }

      appState.user = {
        id: data.user.id,
        email: data.user.email,
        name: name,
        needsOnboarding: true
      };

      // Criação inicial do perfil
      try {
        const { error: profileError } = await supabaseClient.from('profiles').insert({
          id: data.user.id,
          cpf: cpf,
          birth_date: birth,
          full_name: name
        });
        if (profileError) console.error('Erro ao criar perfil:', profileError.message);
      } catch (networkErr) {
        console.error('Erro de rede ao criar perfil:', networkErr);
      }

      switchView('onboarding');
    } else {
      appState.user = { name, email, needsOnboarding: true };
      switchView('onboarding');
    }
  });

  // Logout
  document.getElementById('btn-logout').addEventListener('click', async () => {
    if (supabaseClient) {
      await supabaseClient.auth.signOut();
    }
    appState.user = null;
    appState.transactions = [];
    appState.fuelLogs = [];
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

  // Onboarding Navigation & DB Profile Update
  onbBtnNext.addEventListener('click', async () => {
    if (currentOnbStep === 2) {
      const inc = parseFloat(document.getElementById('onb-income').value) || 0;
      const exp = parseFloat(document.getElementById('onb-expenses').value) || 0;
      appState.onboardingData.income = inc;
      appState.onboardingData.expenses = exp;
    }
    if (currentOnbStep === 4) {
      const age = parseInt(document.getElementById('onb-ret-age').value, 10) || 60;
      const value = parseFloat(document.getElementById('onb-ret-value').value) || 0;
      appState.onboardingData.retirementAge = age;
      appState.onboardingData.retirementIncome = value;

      // Save profile update to Supabase
      if (supabaseClient && appState.user) {
        try {
          const { error: upsertError } = await supabaseClient.from('profiles').upsert({
            id: appState.user.id,
            retirement_target_age: age,
            retirement_target_value: value
          });
          if (upsertError) console.error('Erro ao salvar perfil:', upsertError.message);

          // Insert initial transaction if new
          if (appState.onboardingData.income > 0) {
            const { error: incomeError } = await supabaseClient.from('transactions').insert({
              user_id: appState.user.id,
              description: 'Receita Declarada Onboarding',
              amount: appState.onboardingData.income,
              category: 'receita'
            });
            if (incomeError) console.error('Erro ao salvar receita:', incomeError.message);
          }
          if (appState.onboardingData.expenses > 0) {
            const { error: expenseError } = await supabaseClient.from('transactions').insert({
              user_id: appState.user.id,
              description: 'Despesa Declarada Onboarding',
              amount: -appState.onboardingData.expenses,
              category: 'fixo'
            });
            if (expenseError) console.error('Erro ao salvar despesa:', expenseError.message);
          }
        } catch (networkErr) {
          alert('Não foi possível salvar seus dados no servidor agora. Verifique sua conexão com a internet; seus dados foram mantidos localmente e você pode tentar sincronizar depois.');
        }
      }

      // Local State Sync
      if (appState.transactions.length === 0 && appState.onboardingData.income > 0) {
        appState.transactions.push({
          id: Math.random().toString(36).substr(2, 9),
          description: 'Renda Mensal Declarada',
          amount: appState.onboardingData.income,
          category: 'receita',
          date: new Date().toISOString().split('T')[0]
        });
      }

      appState.user.needsOnboarding = false;
      await fetchUserDataFromSupabase();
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

  formAddTransaction.addEventListener('submit', async (e) => {
    e.preventDefault();
    const desc = document.getElementById('tx-description').value;
    let amt = parseFloat(document.getElementById('tx-amount').value);
    const date = document.getElementById('tx-date').value;
    let cat = 'receita';

    if (appState.currentTxType === 'expense') {
      amt = -Math.abs(amt);
      cat = document.getElementById('tx-category').value;
    }

    if (supabaseClient && appState.user) {
      await supabaseClient.from('transactions').insert({
        user_id: appState.user.id,
        description: desc,
        amount: amt,
        category: cat,
        date: date
      });
      await fetchUserDataFromSupabase();
    } else {
      appState.transactions.unshift({
        id: Math.random().toString(36).substr(2, 9),
        description: desc,
        amount: amt,
        category: cat,
        date: date
      });
    }

    formAddTransaction.reset();
    document.getElementById('tx-date').value = new Date().toISOString().split('T')[0];
    updateUI();
    saveStateToStorage();
  });

  // Add Fuel Form
  const formAddFuel = document.getElementById('form-add-fuel');
  formAddFuel.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = document.getElementById('fuel-type').value;
    const date = document.getElementById('fuel-date').value;
    const spent = parseFloat(document.getElementById('fuel-total').value);
    const units = parseFloat(document.getElementById('fuel-units').value);
    const odom = parseFloat(document.getElementById('fuel-odometer').value) || null;

    if (supabaseClient && appState.user) {
      // 1. Insert Fuel Log
      await supabaseClient.from('fuel_logs').insert({
        user_id: appState.user.id,
        date,
        fuel_type: type,
        total_spent: spent,
        units_filled: units,
        odometer: odom
      });
      // 2. Also register transaction cost
      await supabaseClient.from('transactions').insert({
        user_id: appState.user.id,
        description: `Abastecimento: ${type.toUpperCase()}`,
        amount: -spent,
        category: 'variavel',
        date: date
      });
      await fetchUserDataFromSupabase();
    } else {
      appState.fuelLogs.unshift({
        id: Math.random().toString(36).substr(2, 9),
        date,
        type,
        spent,
        units,
        odometer: odom
      });
      appState.transactions.unshift({
        id: Math.random().toString(36).substr(2, 9),
        description: `Abastecimento: ${type.toUpperCase()}`,
        amount: -spent,
        category: 'variavel',
        date: date
      });
    }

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

  document.getElementById('header-user-name').innerText = `Olá, ${appState.user.name.split(' ')[0]}`;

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

  document.getElementById('dash-balance').innerText = formatCurrency(balance);
  document.getElementById('dash-income').innerText = `+ ${formatCurrency(totalIncome)}`;
  document.getElementById('dash-expenses').innerText = `- ${formatCurrency(totalExpense)}`;

  const fixedPct = totalIncome > 0 ? (fixedExpense / totalIncome) * 100 : 0;
  const varPct = totalIncome > 0 ? (variableExpense / totalIncome) * 100 : 0;
  const invPct = totalIncome > 0 ? (investmentExpense / totalIncome) * 100 : 0;

  document.getElementById('rule-fixed-bar').style.width = `${Math.min(fixedPct, 100)}%`;
  document.getElementById('rule-var-bar').style.width = `${Math.min(varPct, 100)}%`;
  document.getElementById('rule-inv-bar').style.width = `${Math.min(invPct, 100)}%`;

  document.getElementById('rule-fixed-lbl').innerText = `${fixedPct.toFixed(0)}% (${formatCurrency(fixedExpense)})`;
  document.getElementById('rule-variable-lbl').innerText = `${varPct.toFixed(0)}% (${formatCurrency(variableExpense)})`;
  document.getElementById('rule-invest-lbl').innerText = `${invPct.toFixed(0)}% (${formatCurrency(investmentExpense)})`;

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

  const txHistoryList = document.getElementById('tx-history-list');
  txHistoryList.innerHTML = '';
  if (appState.transactions.length === 0) {
    txHistoryList.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhuma transação cadastrada.</p>';
  } else {
    appState.transactions.slice(0, 10).forEach(tx => {
      const isIncome = tx.amount > 0;
      const color = isIncome ? 'text-later-teal' : 'text-later-navy';
      const icon = isIncome ? 'fa-arrow-trend-up text-later-teal bg-later-teal/10' : 'fa-arrow-trend-down text-later-pink bg-later-pink/10';
      const catText = tx.category === 'fixo' ? 'Custo Fixo' : tx.category === 'variavel' ? 'Gasto Variável' : tx.category === 'investimento' ? 'Investimento' : 'Receita';

      const row = document.createElement('div');
      row.className = "bg-white p-4 rounded-2xl border border-slate-100 flex justify-between items-center";
      row.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="w-10 h-10 rounded-xl flex items-center justify-center ${isIncome ? 'bg-later-teal/10' : 'bg-later-pink/10'} text-sm"><i class="fa-solid ${icon}"></i></span>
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
      const rendimentoText = log.odometer ? `• Custo/Km: ${formatCurrency(log.spent / log.units)}` : `• Rendimento: ${(log.spent / log.units).toFixed(2)} R$/unid.`;

      const row = document.createElement('div');
      row.className = "bg-white p-4 rounded-2xl border border-slate-100 flex justify-between items-center";
      row.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="w-10 h-10 rounded-xl bg-later-purple/10 text-later-purple flex items-center justify-center"><i class="fa-solid fa-gas-pump"></i></span>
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

  document.getElementById('target-age-display').innerText = `${appState.onboardingData.retirementAge} anos`;
  document.getElementById('target-value-display').innerText = formatCurrency(appState.onboardingData.retirementIncome);

  const realInterestRate = 0.06;
  const neededPatrimony = (appState.onboardingData.retirementIncome * 12) / realInterestRate;
  document.getElementById('retirement-needed-patrimony').innerText = formatCurrency(neededPatrimony);

  runFutureSimulation();
}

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

function renderCharts() {
  const ctx1 = document.getElementById('chart-income-expenses').getContext('2d');
  const ctx2 = document.getElementById('chart-savings-evolution').getContext('2d');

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

  if (chartIncomeExpenses) chartIncomeExpenses.destroy();
  if (chartSavingsEvolution) chartSavingsEvolution.destroy();

  chartIncomeExpenses = new Chart(ctx1, {
    type: 'doughnut',
    data: {
      labels: ['Ganhos', 'Gasto Fixo', 'Gasto Variável', 'Investidos'],
      datasets: [{
        data: [totalIncome, fixed, variable, investment],
        backgroundColor: ['#00EDA4', '#5D5CB0', '#F98C65', '#93A2FF'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: { font: { family: 'Poppins', size: 11 } }
        }
      }
    }
  });

  const years = [1, 3, 5, 10, 15, 20];
  const monthlyRate = 0.08 / 12;
  const monthlySave = Math.max(investment, 300);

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
        borderColor: '#5D5CB0',
        backgroundColor: 'rgba(93, 92, 176, 0.1)',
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
