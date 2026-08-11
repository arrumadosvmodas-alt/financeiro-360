/**
 * Financeiro 360 - Core Logic, State Management, and Supabase Database Integration
 * Built following the Later Brand Guide principles.
 */

// --- SUPABASE CONFIGURATION ---
// Configuração padrão. Você pode substituir as strings abaixo pelas suas chaves reais do Supabase.
// Se hospedado na Vercel/Railway, você também pode injetá-las em tempo de build, ou usar as do seu painel.
const SUPABASE_URL = window.env?.SUPABASE_URL || "https://kkqcmcproqwuzagjvzjs.supabase.co";
const SUPABASE_ANON_KEY = window.env?.SUPABASE_ANON_KEY || "sb_publishable_bWjPvESse0WKTFsobZ2j4w_CK23EDVp";

// Chave gratuita da brapi.dev (https://brapi.dev/dashboard) usada para cotação do Ibovespa.
// Sem essa chave, os cartões de Selic e IPCA continuam funcionando normalmente (via Banco Central),
// apenas o card do Ibovespa fica indisponível.
const BRAPI_TOKEN = window.env?.BRAPI_TOKEN || "1TsjcqVWFQNgsGoqYCLEAc";

// --- CHART.JS DEFAULTS (Luxo Minimalista dark theme) ---
if (typeof Chart !== 'undefined') {
  Chart.defaults.color = '#c4c7c7';
  Chart.defaults.borderColor = 'rgba(255,255,255,0.08)';
  Chart.defaults.font.family = 'Inter';
}

let supabaseClient = null;
try {
  if (supabase && SUPABASE_URL && SUPABASE_ANON_KEY) {
    supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  }
} catch (e) {
  console.warn("Supabase client não pôde ser inicializado. Usando modo de simulação LocalStorage.", e);
}

// --- PWA: SERVICE WORKER REGISTRATION ---
// Requer HTTPS (ou localhost); em file:// o navegador ignora silenciosamente.
// Um app instalado (PWA) fica aberto por dias em segundo plano e não recarrega
// sozinho, então sem o código abaixo o usuário continua vendo a versão antiga
// mesmo depois de um novo deploy. Os dois listeners resolvem isso:
// - visibilitychange: quando o app volta ao primeiro plano, verifica se há um
//   Service Worker novo no servidor.
// - controllerchange: quando o novo Service Worker assume o controle (após o
//   skipWaiting() do sw.js), recarrega a página automaticamente uma única vez.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((registration) => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          registration.update();
        }
      });
    }).catch((err) => {
      console.warn('Falha ao registrar o Service Worker (PWA offline desativado):', err);
    });

    let refreshingAfterUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshingAfterUpdate) return;
      refreshingAfterUpdate = true;
      window.location.reload();
    });
  });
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
  creditCards: [], // [{id, name, limitTotal, dueDay}]
  creditCardTransactions: [], // [{id, cardId, type: 'compra'|'pagamento', description, amount, date}]
  currentTxTab: 'expense', // 'expense', 'income', 'cards'
  investments: [],
  investmentMovements: [], // [{id, investmentId, type, amount, resultingInvested, resultingValue, date}]
  investmentGoal: null, // {id, name, category, customRate, initialRate, monthlyPlanned, months, goalValue, startDate}
  investmentGoalLogs: [], // [{id, monthRef, contributedAmount}]
  monthlyBudgets: [], // [{id, monthRef: 'YYYY-MM', fixos, diario, lazer, investimentos}] - metas mensais de orçamento
  economicIndices: {
    updatedAt: null,
    selic: { meta: null, month: null, year: null },
    ipca: { month: null, year: null, last12m: null },
    ibov: { points: null, day: null, year: null }
  },
  marketHighlights: {
    updatedAt: null,
    stocks: [], // [{ticker, name, price, changeDay, changeMonth, volume}] - top 3 ações do dia
    fiis: [],   // idem para fundos imobiliários
    trends: []  // ativos (ações e FIIs) em alta no dia E no mês, ranqueados pela força da tendência
  },
  currentTxType: 'expense', // 'expense' or 'income'
  activeInvestTab: 'goals', // 'goals', 'portfolio', 'indices'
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
      const parsed = JSON.parse(stored);
      // Mescla com os valores padrão para não quebrar com estados salvos
      // por versões anteriores do app que não tinham os campos mais novos.
      appState = {
        ...appState,
        ...parsed,
        onboardingData: { ...appState.onboardingData, ...parsed.onboardingData },
        economicIndices: { ...appState.economicIndices, ...parsed.economicIndices },
        marketHighlights: { ...appState.marketHighlights, ...parsed.marketHighlights }
      };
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
let editingTransactionId = null; // id da transação em edição no formulário de Receita/Despesa, ou null
let editingCardId = null; // id do cartão em edição no formulário de Cartões, ou null
const onbBtnBack = document.getElementById('onb-btn-back');
const onbBtnNext = document.getElementById('onb-btn-next');

// Sub views
const subViews = {
  dashboard: document.getElementById('sub-view-dashboard'),
  transactions: document.getElementById('sub-view-transactions'),
  fuel: document.getElementById('sub-view-fuel'),
  investments: document.getElementById('sub-view-investments'),
  budget: document.getElementById('sub-view-budget'),
  reports: document.getElementById('sub-view-reports')
};

// Charts placeholder instances
let chartIncomeExpenses = null;
let chartSavingsEvolution = null;
let chartMonthlySummary = null;
let chartBudgetMonth = null;
let chartBudgetYear = null;

// --- INITIALIZER ---
window.addEventListener('load', async () => {
  loadStateFromStorage();

  // Set up date fields to default to today
  const today = new Date().toISOString().split('T')[0];
  if (document.getElementById('tx-date')) document.getElementById('tx-date').value = today;
  if (document.getElementById('fuel-date')) document.getElementById('fuel-date').value = today;
  if (document.getElementById('inv-date')) document.getElementById('inv-date').value = today;

  // Month selectors (Relatórios e Metas Mensais) default to the current month
  if (document.getElementById('report-month')) document.getElementById('report-month').value = currentMonthRef();
  if (document.getElementById('budget-month')) document.getElementById('budget-month').value = currentMonthRef();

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
    } else {
      // Sem sessão válida no Supabase: não confiar em um usuário salvo localmente
      // (ex.: de um cadastro anterior nunca concluído, ou sessão expirada), senão a
      // tela de login é pulada indevidamente. Sempre exigir login neste caso.
      appState.user = null;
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

    // 3b. Fetch Credit Cards
    const { data: cards, error: cardsError } = await supabaseClient
      .from('credit_cards')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('created_at', { ascending: true });

    if (!cardsError && cards) {
      appState.creditCards = cards.map(c => ({
        id: c.id,
        name: c.name,
        limitTotal: parseFloat(c.limit_total),
        dueDay: c.due_day
      }));
    } else if (cardsError) {
      console.error('Erro ao buscar cartões de crédito:', cardsError.message);
    }

    // 3c. Fetch Credit Card Transactions (compras e pagamentos de fatura)
    const { data: cardTxs, error: cardTxError } = await supabaseClient
      .from('credit_card_transactions')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('date', { ascending: false });

    if (!cardTxError && cardTxs) {
      appState.creditCardTransactions = cardTxs.map(t => ({
        id: t.id,
        cardId: t.card_id,
        type: t.type,
        description: t.description,
        amount: parseFloat(t.amount),
        date: t.date
      }));
    } else if (cardTxError) {
      console.error('Erro ao buscar movimentações dos cartões:', cardTxError.message);
    }

    // 3d. Fetch Monthly Budgets (metas mensais de orçamento por categoria)
    // Se a tabela ainda não existir no Supabase, mantém os valores locais (LocalStorage).
    const { data: budgets, error: budgetError } = await supabaseClient
      .from('monthly_budgets')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('month_ref', { ascending: true });

    if (!budgetError && budgets) {
      appState.monthlyBudgets = budgets.map(b => ({
        id: b.id,
        monthRef: b.month_ref,
        fixos: parseFloat(b.fixed_costs) || 0,
        diario: parseFloat(b.daily_spending) || 0,
        lazer: parseFloat(b.leisure) || 0,
        investimentos: parseFloat(b.investments) || 0
      }));
    } else if (budgetError) {
      console.warn('Tabela monthly_budgets indisponível (execute supabase_monthly_budgets.sql). Usando metas locais.', budgetError.message);
    }

    // 4. Fetch Investment Portfolio
    const { data: invs, error: iError } = await supabaseClient
      .from('investments')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('date', { ascending: false });

    if (!iError && invs) {
      appState.investments = invs.map(i => ({
        id: i.id,
        name: i.name,
        type: i.type,
        invested: parseFloat(i.invested_amount),
        current: parseFloat(i.current_value),
        date: i.date,
        goalId: i.goal_id || null
      }));
    } else if (iError) {
      console.error('Erro ao buscar carteira de investimentos:', iError.message);
    }

    // 4b. Fetch Investment Movements (histórico de aportes/saques/ajustes por ativo)
    const { data: movs, error: mError } = await supabaseClient
      .from('investment_movements')
      .select('*')
      .eq('user_id', appState.user.id)
      .order('movement_date', { ascending: true });

    if (!mError && movs) {
      appState.investmentMovements = movs.map(m => ({
        id: m.id,
        investmentId: m.investment_id,
        type: m.type,
        amount: parseFloat(m.amount),
        resultingInvested: parseFloat(m.resulting_invested),
        resultingValue: parseFloat(m.resulting_value),
        date: m.movement_date
      }));
    } else if (mError) {
      console.error('Erro ao buscar histórico da carteira:', mError.message);
    }

    // 5. Fetch Active Investment Goal (tracking)
    const { data: goals, error: gError } = await supabaseClient
      .from('investment_goals')
      .select('*')
      .eq('user_id', appState.user.id)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1);

    if (!gError && goals && goals.length > 0) {
      const g = goals[0];
      appState.investmentGoal = {
        id: g.id,
        name: g.name,
        category: g.category,
        customRate: g.custom_rate !== null ? parseFloat(g.custom_rate) : null,
        initialRate: parseFloat(g.initial_rate),
        monthlyPlanned: parseFloat(g.monthly_contribution),
        months: g.months_target,
        goalValue: parseFloat(g.goal_value),
        startDate: g.start_date
      };

      const { data: logs, error: lError } = await supabaseClient
        .from('investment_goal_logs')
        .select('*')
        .eq('goal_id', g.id)
        .order('month_ref', { ascending: true });

      if (!lError && logs) {
        appState.investmentGoalLogs = logs.map(l => ({
          id: l.id,
          monthRef: l.month_ref,
          contributedAmount: parseFloat(l.contributed_amount)
        }));
      } else if (lError) {
        console.error('Erro ao buscar histórico de aportes da meta:', lError.message);
      }
    } else if (!gError) {
      appState.investmentGoal = null;
      appState.investmentGoalLogs = [];
    } else {
      console.error('Erro ao buscar meta de investimento:', gError.message);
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

  if (targetSubView === 'budget') {
    renderBudgetView();
  }

  if (targetSubView === 'investments') {
    switchInvestTab(appState.activeInvestTab || 'goals');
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
      document.querySelectorAll('.onb-opt-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-luxo-tint'));
      btn.classList.add('border-later-purple', 'bg-luxo-tint');
      appState.onboardingData.objective = btn.getAttribute('data-val');
    });
  });

  // Onboarding Risk Selection
  document.querySelectorAll('.onb-risk-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-risk-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-luxo-tint'));
      btn.classList.add('border-later-purple', 'bg-luxo-tint');
      appState.onboardingData.riskProfile = btn.getAttribute('data-val');
    });
  });

  // Onboarding Debt Selection
  document.querySelectorAll('.onb-debt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-debt-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-luxo-tint'));
      btn.classList.add('border-later-purple', 'bg-luxo-tint');
      appState.onboardingData.hasDebt = btn.getAttribute('data-val') === 'true';
    });
  });

  // Onboarding Months selection
  document.querySelectorAll('.onb-months-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.onb-months-btn').forEach(b => b.classList.remove('border-later-purple', 'bg-luxo-tint'));
      btn.classList.add('border-later-purple', 'bg-luxo-tint');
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
  const formAddTransaction = document.getElementById('form-add-transaction');

  document.getElementById('btn-tx-tab-expense').addEventListener('click', () => setActiveTxTab('expense'));
  document.getElementById('btn-tx-tab-income').addEventListener('click', () => setActiveTxTab('income'));
  document.getElementById('btn-tx-tab-cards').addEventListener('click', () => setActiveTxTab('cards'));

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

    if (editingTransactionId) {
      const id = editingTransactionId;
      if (supabaseClient && appState.user) {
        const { error } = await supabaseClient.from('transactions')
          .update({ description: desc, amount: amt, category: cat, date })
          .eq('id', id);
        if (error) {
          alert(`Não foi possível salvar as alterações: ${error.message}`);
          return;
        }
        await fetchUserDataFromSupabase();
      } else {
        const tx = appState.transactions.find(t => t.id === id);
        if (tx) {
          tx.description = desc;
          tx.amount = amt;
          tx.category = cat;
          tx.date = date;
        }
      }
      cancelEditTransaction();
    } else {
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
    }

    updateUI();
    saveStateToStorage();
  });

  document.getElementById('btn-cancel-edit-transaction').addEventListener('click', cancelEditTransaction);

  // Transaction history actions (event delegation): Editar / Excluir
  document.getElementById('tx-history-list').addEventListener('click', (e) => {
    const editBtn = e.target.closest('.btn-edit-tx');
    if (editBtn) {
      startEditTransaction(editBtn.getAttribute('data-id'));
      return;
    }
    const deleteBtn = e.target.closest('.btn-delete-tx');
    if (deleteBtn) {
      deleteTransaction(deleteBtn.getAttribute('data-id'));
    }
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
      try {
        // 1. Insert Fuel Log
        const { error: fuelError } = await supabaseClient.from('fuel_logs').insert({
          user_id: appState.user.id,
          date,
          fuel_type: type,
          total_spent: spent,
          units_filled: units,
          odometer: odom
        });
        if (fuelError) {
          alert(`Não foi possível registrar o abastecimento: ${fuelError.message}`);
          return;
        }
        // 2. Also register transaction cost
        const { error: txError } = await supabaseClient.from('transactions').insert({
          user_id: appState.user.id,
          description: `Abastecimento: ${type.toUpperCase()}`,
          amount: -spent,
          category: 'variavel',
          date: date
        });
        if (txError) {
          alert(`Abastecimento registrado, mas não foi possível lançar a despesa no Resumo: ${txError.message}`);
        }
        await fetchUserDataFromSupabase();
      } catch (networkErr) {
        alert('Não foi possível registrar o abastecimento agora. Verifique sua conexão com a internet.');
        return;
      }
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

  // Investment Sub-Tabs (Metas / Carteira / Índices)
  document.querySelectorAll('.invest-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchInvestTab(btn.getAttribute('data-invest-tab'));
    });
  });

  // Add Investment (Portfolio) Form
  const formAddInvestment = document.getElementById('form-add-investment');
  formAddInvestment.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('inv-name').value;
    const type = document.getElementById('inv-type').value;
    const invested = parseFloat(document.getElementById('inv-invested').value);
    const current = parseFloat(document.getElementById('inv-current').value);
    const date = document.getElementById('inv-date').value;

    if (supabaseClient && appState.user) {
      try {
        const { data, error } = await supabaseClient.from('investments').insert({
          user_id: appState.user.id,
          name,
          type,
          invested_amount: invested,
          current_value: current,
          date
        }).select().single();
        if (error) {
          console.error('Erro ao salvar ativo:', error.message);
        } else {
          const { error: movError } = await supabaseClient.from('investment_movements').insert({
            investment_id: data.id,
            user_id: appState.user.id,
            type: 'aporte',
            amount: invested,
            resulting_invested: invested,
            resulting_value: current,
            movement_date: date
          });
          if (movError) console.error('Erro ao registrar histórico do ativo:', movError.message);
        }
        await fetchUserDataFromSupabase();
      } catch (networkErr) {
        alert('Não foi possível salvar o ativo agora. Verifique sua conexão com a internet.');
      }
    } else {
      const newId = Math.random().toString(36).substr(2, 9);
      appState.investments.unshift({ id: newId, name, type, invested, current, date });
      appState.investmentMovements.push({
        id: Math.random().toString(36).substr(2, 9),
        investmentId: newId,
        type: 'aporte',
        amount: invested,
        resultingInvested: invested,
        resultingValue: current,
        date
      });
    }

    formAddInvestment.reset();
    document.getElementById('inv-date').value = new Date().toISOString().split('T')[0];
    updateUI();
    saveStateToStorage();
  });

  // Portfolio row actions (event delegation): Editar / Aportar / Sacar / Ajustar Valor / Excluir
  document.getElementById('portfolio-list').addEventListener('click', async (e) => {
    const deleteBtn = e.target.closest('.btn-delete-investment');
    if (deleteBtn) {
      const id = deleteBtn.getAttribute('data-id');
      if (!confirm('Remover este ativo e todo o seu histórico da carteira?')) return;

      if (supabaseClient && appState.user) {
        try {
          const { error } = await supabaseClient.from('investments').delete().eq('id', id);
          if (error) console.error('Erro ao remover ativo:', error.message);
          await fetchUserDataFromSupabase();
        } catch (networkErr) {
          alert('Não foi possível remover o ativo agora. Verifique sua conexão com a internet.');
        }
      } else {
        appState.investments = appState.investments.filter(i => i.id !== id);
        appState.investmentMovements = appState.investmentMovements.filter(m => m.investmentId !== id);
      }

      updateUI();
      saveStateToStorage();
      return;
    }

    const actionBtn = e.target.closest('.btn-asset-action');
    if (actionBtn) {
      openAssetActionForm(actionBtn.getAttribute('data-id'), actionBtn.getAttribute('data-action'));
    }
  });

  document.getElementById('btn-cancel-asset-action').addEventListener('click', closeAssetActionForm);
  document.getElementById('btn-confirm-asset-action').addEventListener('click', confirmAssetAction);

  // Refresh Economic Indices
  document.getElementById('btn-refresh-indices').addEventListener('click', () => {
    fetchEconomicIndices();
  });

  // Simulator: mode toggle (Projeção / Meta)
  document.querySelectorAll('.sim-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-sim-mode');
      document.querySelectorAll('.sim-mode-btn').forEach(b => {
        const active = b.getAttribute('data-sim-mode') === mode;
        b.className = `sim-mode-btn flex-1 py-3 text-xs font-bold text-center rounded-xl transition-all ${active ? 'bg-later-purple text-[#1c1c1c]' : 'text-later-gray hover:bg-slate-50'}`;
      });
      document.getElementById('sim-mode-projection-panel').classList.toggle('hidden', mode !== 'projection');
      document.getElementById('sim-mode-goal-panel').classList.toggle('hidden', mode !== 'goal');
    });
  });

  // Simulator: Projeção inputs
  ['sim2-monthly', 'sim2-years', 'sim2-rate-type', 'sim2-custom-rate'].forEach(id => {
    document.getElementById(id).addEventListener('input', runProjectionSimulation);
    document.getElementById(id).addEventListener('change', runProjectionSimulation);
  });

  // Simulator: Meta inputs
  ['sim3-monthly', 'sim3-years', 'sim3-goal'].forEach(id => {
    document.getElementById(id).addEventListener('input', runGoalSimulation);
  });

  // Adopt Projection simulation as a tracked Goal
  document.getElementById('btn-adopt-projection').addEventListener('click', () => {
    const monthly = parseFloat(document.getElementById('sim2-monthly').value) || 0;
    const years = parseFloat(document.getElementById('sim2-years').value) || 0;
    const rateType = document.getElementById('sim2-rate-type').value;
    const customRate = parseFloat(document.getElementById('sim2-custom-rate').value) || 0;
    const months = Math.round(years * 12);
    const initialRate = getReferenceRate(rateType, customRate);
    const goalValue = futureValueMonthly(monthly, initialRate, months);

    openAdoptGoalForm({ category: rateType, initialRate, monthlyPlanned: monthly, months, goalValue });
  });

  // Adopt one of the Goal-mode options as a tracked Goal (event delegation)
  document.getElementById('sim3-options-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-adopt-goal-option');
    if (!btn) return;
    openAdoptGoalForm({
      category: btn.getAttribute('data-category'),
      initialRate: parseFloat(btn.getAttribute('data-rate')),
      monthlyPlanned: parseFloat(btn.getAttribute('data-monthly')),
      months: parseInt(btn.getAttribute('data-months'), 10),
      goalValue: parseFloat(btn.getAttribute('data-goal'))
    });
  });

  document.getElementById('btn-cancel-adopt-goal').addEventListener('click', closeAdoptGoalForm);
  document.getElementById('btn-confirm-adopt-goal').addEventListener('click', confirmAdoptGoal);
  document.getElementById('btn-archive-goal').addEventListener('click', archiveGoal);

  // Register this month's contribution to the active goal
  document.getElementById('form-goal-log').addEventListener('submit', (e) => {
    e.preventDefault();
    const monthRef = e.target.dataset.monthRef;
    const amount = parseFloat(document.getElementById('goal-log-amount').value) || 0;
    submitGoalLog(monthRef, amount);
  });

  // Add/Edit Credit Card Form
  const formAddCard = document.getElementById('form-add-card');
  formAddCard.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('card-name').value;
    const limitTotal = parseFloat(document.getElementById('card-limit').value) || 0;
    const dueDay = parseInt(document.getElementById('card-due-day').value, 10) || null;

    if (editingCardId) {
      const id = editingCardId;
      if (supabaseClient && appState.user) {
        try {
          const { error } = await supabaseClient.from('credit_cards')
            .update({ name, limit_total: limitTotal, due_day: dueDay })
            .eq('id', id);
          if (error) {
            alert(`Não foi possível salvar as alterações: ${error.message}`);
            return;
          }
          await fetchUserDataFromSupabase();
        } catch (networkErr) {
          alert('Não foi possível salvar as alterações agora. Verifique sua conexão com a internet.');
          return;
        }
      } else {
        const card = appState.creditCards.find(c => c.id === id);
        if (card) {
          card.name = name;
          card.limitTotal = limitTotal;
          card.dueDay = dueDay;
        }
      }
      cancelEditCard();
    } else {
      if (supabaseClient && appState.user) {
        try {
          const { error } = await supabaseClient.from('credit_cards').insert({
            user_id: appState.user.id,
            name,
            limit_total: limitTotal,
            due_day: dueDay
          });
          if (error) {
            alert(`Não foi possível salvar o cartão: ${error.message}`);
            return;
          }
          await fetchUserDataFromSupabase();
        } catch (networkErr) {
          alert('Não foi possível salvar o cartão agora. Verifique sua conexão com a internet.');
          return;
        }
      } else {
        appState.creditCards.push({ id: Math.random().toString(36).substr(2, 9), name, limitTotal, dueDay });
      }
      formAddCard.reset();
    }

    renderCreditCards();
    saveStateToStorage();
  });

  document.getElementById('btn-cancel-edit-card').addEventListener('click', cancelEditCard);

  // Card row actions (event delegation): Registrar Compra / Pagar Fatura / Editar / Excluir
  document.getElementById('cards-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('.btn-edit-card');
    if (editBtn) {
      startEditCard(editBtn.getAttribute('data-id'));
      return;
    }

    const deleteBtn = e.target.closest('.btn-delete-card');
    if (deleteBtn) {
      const id = deleteBtn.getAttribute('data-id');
      if (!confirm('Remover este cartão e todo o seu histórico de compras/pagamentos?')) return;

      if (supabaseClient && appState.user) {
        try {
          const { error } = await supabaseClient.from('credit_cards').delete().eq('id', id);
          if (error) console.error('Erro ao remover cartão:', error.message);
          await fetchUserDataFromSupabase();
        } catch (networkErr) {
          alert('Não foi possível remover o cartão agora. Verifique sua conexão com a internet.');
        }
      } else {
        appState.creditCards = appState.creditCards.filter(c => c.id !== id);
        appState.creditCardTransactions = appState.creditCardTransactions.filter(t => t.cardId !== id);
      }

      if (editingCardId === id) cancelEditCard();
      renderCreditCards();
      saveStateToStorage();
      return;
    }

    const actionBtn = e.target.closest('.btn-card-action');
    if (actionBtn) {
      openCardActionForm(actionBtn.getAttribute('data-id'), actionBtn.getAttribute('data-action'));
      return;
    }

    const statementBtn = e.target.closest('.btn-card-statement');
    if (statementBtn) {
      const id = statementBtn.getAttribute('data-id');
      if (expandedCardIds.has(id)) expandedCardIds.delete(id);
      else expandedCardIds.add(id);
      renderCreditCards();
    }
  });

  document.getElementById('btn-cancel-card-action').addEventListener('click', closeCardActionForm);
  document.getElementById('btn-confirm-card-action').addEventListener('click', confirmCardAction);

  // --- Edit Receitas/Gastos do Mês (dashboard) ---
  document.getElementById('btn-edit-income').addEventListener('click', () => openDashboardTotalEdit('income'));
  document.getElementById('btn-edit-expenses').addEventListener('click', () => openDashboardTotalEdit('expense'));
  document.getElementById('btn-cancel-income').addEventListener('click', () => closeDashboardTotalEdit('income'));
  document.getElementById('btn-cancel-expenses').addEventListener('click', () => closeDashboardTotalEdit('expense'));
  document.getElementById('btn-save-income').addEventListener('click', () => saveDashboardTotalEdit('income'));
  document.getElementById('btn-save-expenses').addEventListener('click', () => saveDashboardTotalEdit('expense'));

  // --- Carteira: controles do gráfico de comparação de ativos ---
  document.getElementById('portfolio-chart-assets').addEventListener('click', (e) => {
    const chip = e.target.closest('.pchart-asset-chip');
    if (chip) {
      togglePortfolioAsset(chip.getAttribute('data-id'));
      return;
    }
    if (e.target.closest('#btn-pchart-all')) {
      portfolioChartSelection = null;
      renderPortfolioEvolutionChart();
    }
  });

  document.querySelectorAll('.pchart-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      portfolioChartMode = btn.getAttribute('data-mode');
      renderPortfolioEvolutionChart();
    });
  });

  document.getElementById('btn-pchart-consolidado').addEventListener('click', () => {
    portfolioChartShowConsolidated = !portfolioChartShowConsolidated;
    renderPortfolioEvolutionChart();
  });

  // --- Relatórios: troca de mês de referência ---
  document.getElementById('report-month').addEventListener('change', renderCharts);

  // --- Metas Mensais (Orçamento) ---
  document.getElementById('budget-month').addEventListener('change', renderBudgetView);
  document.getElementById('form-budget').addEventListener('submit', saveMonthlyBudget);
}

// --- INVESTMENTS: SUB-TABS ---
function switchInvestTab(tab) {
  appState.activeInvestTab = tab;

  ['goals', 'portfolio', 'indices', 'simulator'].forEach(key => {
    const panel = document.getElementById(`invest-tab-${key}`);
    const btn = document.getElementById(`btn-invest-tab-${key}`);
    if (key === tab) {
      panel.classList.remove('hidden');
      btn.className = "invest-tab-btn flex-1 py-2.5 text-xs font-bold text-center rounded-xl bg-later-purple text-[#1c1c1c] transition-all";
    } else {
      panel.classList.add('hidden');
      btn.className = "invest-tab-btn flex-1 py-2.5 text-xs font-bold text-center rounded-xl text-later-gray hover:bg-slate-50 transition-all";
    }
  });

  if ((tab === 'indices' || tab === 'simulator') && !appState.economicIndices.updatedAt) {
    fetchEconomicIndices();
  } else if (tab === 'simulator') {
    runProjectionSimulation();
    runGoalSimulation();
  }

  if (tab === 'simulator') {
    renderGoalTracking();
  }

  saveStateToStorage();
}

// --- INVESTMENTS: PORTFOLIO (CARTEIRA) ---
function renderPortfolio() {
  let totalInvested = 0;
  let totalCurrent = 0;

  const list = document.getElementById('portfolio-list');
  list.innerHTML = '';

  if (appState.investments.length === 0) {
    list.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhum ativo cadastrado na carteira.</p>';
  } else {
    const typeLabels = {
      renda_fixa: 'Renda Fixa',
      acoes: 'Ações',
      fundos_imobiliarios: 'Fundos Imobiliários',
      fundos: 'Fundos de Investimento',
      cripto: 'Criptomoedas',
      outro: 'Outro'
    };

    appState.investments.forEach(inv => {
      totalInvested += inv.invested;
      totalCurrent += inv.current;
      const profit = inv.current - inv.invested;
      const profitPct = inv.invested > 0 ? (profit / inv.invested) * 100 : 0;
      const isProfit = profit >= 0;

      const row = document.createElement('div');
      row.className = "bg-luxo-surface p-4 rounded-2xl border border-slate-100 flex justify-between items-center";
      row.innerHTML = `
        <div class="flex items-center gap-3">
          <span class="w-10 h-10 rounded-xl bg-later-purple/10 text-later-purple flex items-center justify-center"><i class="fa-solid fa-coins"></i></span>
          <div>
            <p class="text-sm font-bold text-later-navy">${inv.name}</p>
            <p class="text-[10px] text-later-gray">${typeLabels[inv.type] || 'Outro'} • ${formatDate(inv.date)}</p>
            ${inv.goalId && appState.investmentGoal && appState.investmentGoal.id === inv.goalId
              ? '<p class="text-[10px] font-bold text-later-purple mt-0.5"><i class="fa-solid fa-bullseye"></i> Vinculado à Meta (Simulador)</p>'
              : ''}
          </div>
        </div>
        <div class="text-right shrink-0">
          <p class="text-sm font-extrabold text-later-navy">${formatCurrency(inv.current)}</p>
          <p class="text-[10px] font-bold ${isProfit ? 'text-later-teal' : 'text-later-pink'}">${isProfit ? '+' : ''}${profitPct.toFixed(1)}%</p>
        </div>
      `;
      row.querySelector('div.flex.items-center.gap-3').classList.add('flex-1', 'min-w-0');

      const actions = document.createElement('div');
      actions.className = "flex items-center justify-end gap-1 mt-3 pt-3 border-t border-slate-100";
      actions.innerHTML = `
        <button class="btn-asset-action text-later-purple hover:bg-later-purple/10 rounded-lg px-2 py-1.5 text-[10px] font-bold flex items-center gap-1" data-id="${inv.id}" data-action="edit"><i class="fa-solid fa-pen"></i> Editar</button>
        <button class="btn-asset-action text-later-teal hover:bg-later-teal/10 rounded-lg px-2 py-1.5 text-[10px] font-bold flex items-center gap-1" data-id="${inv.id}" data-action="aportar"><i class="fa-solid fa-plus"></i> Investir</button>
        <button class="btn-asset-action text-later-pink hover:bg-later-pink/10 rounded-lg px-2 py-1.5 text-[10px] font-bold flex items-center gap-1" data-id="${inv.id}" data-action="sacar"><i class="fa-solid fa-minus"></i> Sacar</button>
        <button class="btn-asset-action text-later-gray hover:bg-slate-100 rounded-lg px-2 py-1.5 text-[10px] font-bold flex items-center gap-1" data-id="${inv.id}" data-action="ajustar"><i class="fa-solid fa-arrows-rotate"></i> Atualizar</button>
        <button class="btn-delete-investment text-slate-300 hover:text-later-pink p-1.5" data-id="${inv.id}"><i class="fa-solid fa-trash-can"></i></button>
      `;

      const wrapper = document.createElement('div');
      wrapper.className = "bg-luxo-surface p-4 rounded-2xl border border-slate-100";
      wrapper.appendChild(row);
      wrapper.appendChild(actions);
      row.className = "flex justify-between items-center";
      list.appendChild(wrapper);
    });
  }

  const totalProfit = totalCurrent - totalInvested;
  const totalProfitPct = totalInvested > 0 ? (totalProfit / totalInvested) * 100 : 0;

  document.getElementById('portfolio-current-total').innerText = formatCurrency(totalCurrent);
  document.getElementById('portfolio-invested-total').innerText = formatCurrency(totalInvested);
  const profitEl = document.getElementById('portfolio-profit-total');
  profitEl.innerText = `${totalProfit >= 0 ? '+' : ''}${formatCurrency(totalProfit)} (${totalProfitPct.toFixed(1)}%)`;
  profitEl.className = `text-sm font-extrabold ${totalProfit >= 0 ? 'text-later-teal' : 'text-later-pink'}`;

  renderPortfolioEvolutionChart();
}

// --- INVESTMENTS: PORTFOLIO ACTIONS (Editar / Aportar / Sacar / Ajustar Valor) ---
let currentAssetAction = null; // {investmentId, action}

function openAssetActionForm(investmentId, action) {
  const inv = appState.investments.find(i => i.id === investmentId);
  if (!inv) return;

  currentAssetAction = { investmentId, action };
  const box = document.getElementById('asset-action-box');
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const titles = {
    edit: `Editar: ${inv.name}`,
    aportar: `Investir mais em: ${inv.name}`,
    sacar: `Sacar de: ${inv.name}`,
    ajustar: `Atualizar valor atual: ${inv.name}`
  };
  document.getElementById('asset-action-title').innerText = titles[action] || inv.name;

  const metaFields = document.getElementById('asset-action-meta-fields');
  const amountBox = document.getElementById('asset-action-amount-box');
  const amountLabel = document.getElementById('asset-action-amount-label');
  const dateLabel = document.getElementById('asset-action-date-label');
  const dateInput = document.getElementById('asset-action-date');

  metaFields.classList.toggle('hidden', action !== 'edit');
  amountBox.classList.toggle('hidden', action === 'edit');

  if (action === 'edit') {
    document.getElementById('asset-action-name').value = inv.name;
    document.getElementById('asset-action-type').value = inv.type;
    document.getElementById('asset-action-invested').value = inv.invested;
    document.getElementById('asset-action-current').value = inv.current;
    dateLabel.innerText = 'Data da Aplicação';
    dateInput.value = inv.date;
  } else if (action === 'aportar') {
    amountLabel.innerText = 'Valor a Investir (R$)';
    document.getElementById('asset-action-amount').value = '';
    dateLabel.innerText = 'Data do Aporte';
    dateInput.value = new Date().toISOString().split('T')[0];
  } else if (action === 'sacar') {
    amountLabel.innerText = 'Valor a Sacar (R$)';
    document.getElementById('asset-action-amount').value = '';
    dateLabel.innerText = 'Data do Saque';
    dateInput.value = new Date().toISOString().split('T')[0];
  } else if (action === 'ajustar') {
    amountLabel.innerText = 'Novo Valor Atual (R$)';
    document.getElementById('asset-action-amount').value = inv.current;
    dateLabel.innerText = 'Data da Atualização';
    dateInput.value = new Date().toISOString().split('T')[0];
  }
}

function closeAssetActionForm() {
  currentAssetAction = null;
  document.getElementById('asset-action-box').classList.add('hidden');
}

async function confirmAssetAction() {
  if (!currentAssetAction) return;
  const { investmentId, action } = currentAssetAction;
  const inv = appState.investments.find(i => i.id === investmentId);
  if (!inv) return;

  const date = document.getElementById('asset-action-date').value;
  if (!date) {
    alert('Informe a data.');
    return;
  }

  let newInvested = inv.invested;
  let newCurrent = inv.current;
  let newName = inv.name;
  let newType = inv.type;
  let movementType = 'ajuste';
  let movementAmount = 0;

  if (action === 'edit') {
    newName = document.getElementById('asset-action-name').value.trim();
    newType = document.getElementById('asset-action-type').value;
    newInvested = parseFloat(document.getElementById('asset-action-invested').value) || 0;
    newCurrent = parseFloat(document.getElementById('asset-action-current').value) || 0;
    if (!newName) {
      alert('Informe o nome do ativo.');
      return;
    }
    movementType = 'ajuste';
    movementAmount = newInvested - inv.invested;
  } else {
    const amount = parseFloat(document.getElementById('asset-action-amount').value) || 0;
    if (amount <= 0) {
      alert('Informe um valor maior que zero.');
      return;
    }
    if (action === 'aportar') {
      newInvested = inv.invested + amount;
      newCurrent = inv.current + amount;
      movementType = 'aporte';
      movementAmount = amount;
    } else if (action === 'sacar') {
      if (amount > inv.current) {
        alert('O valor de saque não pode ser maior que o valor atual do ativo.');
        return;
      }
      newCurrent = inv.current - amount;
      newInvested = Math.max(0, inv.invested - amount);
      movementType = 'saque';
      movementAmount = amount;
    } else if (action === 'ajustar') {
      newCurrent = amount;
      movementType = 'ajuste';
      movementAmount = 0;
    }
  }

  if (supabaseClient && appState.user) {
    try {
      const { error } = await supabaseClient.from('investments').update({
        name: newName,
        type: newType,
        invested_amount: newInvested,
        current_value: newCurrent
      }).eq('id', investmentId);
      if (error) {
        alert(`Não foi possível salvar: ${error.message}`);
        return;
      }
      const { error: movError } = await supabaseClient.from('investment_movements').insert({
        investment_id: investmentId,
        user_id: appState.user.id,
        type: movementType,
        amount: movementAmount,
        resulting_invested: newInvested,
        resulting_value: newCurrent,
        movement_date: date
      });
      if (movError) console.error('Erro ao registrar movimento:', movError.message);
      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível salvar agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    inv.name = newName;
    inv.type = newType;
    inv.invested = newInvested;
    inv.current = newCurrent;
    appState.investmentMovements.push({
      id: Math.random().toString(36).substr(2, 9),
      investmentId,
      type: movementType,
      amount: movementAmount,
      resultingInvested: newInvested,
      resultingValue: newCurrent,
      date
    });
  }

  closeAssetActionForm();
  updateUI();
  saveStateToStorage();
}

let chartPortfolioEvolution = null;

// --- GRÁFICO DA CARTEIRA: COMPARAÇÃO DE ATIVOS + CONSOLIDADO ---
// O usuário escolhe 1 ou mais ativos (cada um vira uma linha com cor própria),
// alterna entre Valor (R$) e Rentabilidade (%) e liga/desliga a linha de
// Consolidado (soma dos ativos selecionados).
let portfolioChartMode = 'valor'; // 'valor' | 'rentab'
let portfolioChartShowConsolidated = true;
let portfolioChartSelection = null; // null = todos os ativos; senão Set de ids

const PORTFOLIO_CHART_COLORS = ['#5D5CB0', '#00C88A', '#F98C65', '#25C6FE', '#FFB404', '#93A2FF', '#E86AA6', '#7B8994'];

function portfolioAssetColor(index) {
  return PORTFOLIO_CHART_COLORS[index % PORTFOLIO_CHART_COLORS.length];
}

// Seleção efetiva: descarta ids de ativos que foram excluídos da carteira
function getPortfolioSelection() {
  const ids = appState.investments.map(i => i.id);
  if (portfolioChartSelection === null) return new Set(ids);
  return new Set([...portfolioChartSelection].filter(id => ids.includes(id)));
}

function togglePortfolioAsset(id) {
  const sel = getPortfolioSelection();
  if (sel.has(id)) {
    sel.delete(id);
  } else {
    sel.add(id);
  }
  // Se voltou a incluir todos, guarda como "todos" (novos ativos entram sozinhos)
  portfolioChartSelection = sel.size === appState.investments.length ? null : sel;
  renderPortfolioEvolutionChart();
}

function renderPortfolioChartControls() {
  const sel = getPortfolioSelection();

  const chips = appState.investments.map((inv, i) => {
    const color = portfolioAssetColor(i);
    const selected = sel.has(inv.id);
    return `<button type="button" class="pchart-asset-chip text-[10px] font-bold px-2.5 py-1 rounded-full border transition-all ${selected ? 'text-white' : 'bg-luxo-surface text-later-gray border-slate-200 hover:border-slate-300'}"
      ${selected ? `style="background:${color};border-color:${color}"` : ''} data-id="${inv.id}">${inv.name}</button>`;
  }).join('');

  const allSelected = portfolioChartSelection === null;
  const allBtn = `<button type="button" id="btn-pchart-all" class="text-[10px] font-bold px-2.5 py-1 rounded-full border transition-all ${allSelected ? 'bg-luxo-abyss text-white border-luxo-outline' : 'border-later-purple text-later-purple hover:bg-later-purple/5'}">Todos</button>`;

  document.getElementById('portfolio-chart-assets').innerHTML = allBtn + chips;

  // Botões de modo (Valor / Rentabilidade)
  document.querySelectorAll('.pchart-mode-btn').forEach(btn => {
    const active = btn.getAttribute('data-mode') === portfolioChartMode;
    btn.className = `pchart-mode-btn text-[10px] font-bold px-2.5 py-1.5 rounded-lg transition-all ${active ? 'bg-luxo-surface text-later-purple shadow-sm' : 'text-later-gray'}`;
  });

  // Toggle de consolidado
  const consBtn = document.getElementById('btn-pchart-consolidado');
  consBtn.className = `text-[10px] font-bold px-2.5 py-1.5 rounded-xl border transition-all ${portfolioChartShowConsolidated ? 'bg-luxo-abyss text-white border-luxo-outline' : 'bg-luxo-surface text-later-gray border-slate-200 hover:border-slate-300'}`;
}

function renderPortfolioEvolutionChart() {
  const card = document.getElementById('portfolio-evolution-card');
  const movements = appState.investmentMovements;

  if (!movements || movements.length === 0 || appState.investments.length === 0) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');

  renderPortfolioChartControls();

  const sel = getPortfolioSelection();
  const selectedAssets = appState.investments
    .map((inv, i) => ({ ...inv, color: portfolioAssetColor(i) }))
    .filter(inv => sel.has(inv.id));

  const chartBox = document.getElementById('portfolio-chart-box');
  const emptyMsg = document.getElementById('portfolio-chart-empty');
  const note = document.getElementById('portfolio-chart-note');

  if (selectedAssets.length === 0) {
    chartBox.classList.add('hidden');
    emptyMsg.classList.remove('hidden');
    note.innerText = '';
    if (chartPortfolioEvolution) { chartPortfolioEvolution.destroy(); chartPortfolioEvolution = null; }
    return;
  }
  chartBox.classList.remove('hidden');
  emptyMsg.classList.add('hidden');

  const selectedIds = selectedAssets.map(a => a.id);
  const relevantMovs = movements
    .filter(m => selectedIds.includes(m.investmentId))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (relevantMovs.length === 0) {
    chartBox.classList.add('hidden');
    emptyMsg.classList.remove('hidden');
    emptyMsg.innerText = 'Os ativos selecionados ainda não têm movimentações registradas.';
    if (chartPortfolioEvolution) { chartPortfolioEvolution.destroy(); chartPortfolioEvolution = null; }
    return;
  }
  emptyMsg.innerText = 'Selecione ao menos um ativo acima para ver o gráfico.';

  const dates = [...new Set(relevantMovs.map(m => m.date))].sort();
  const isRentab = portfolioChartMode === 'rentab';

  // Percorre as datas carregando a última posição conhecida de cada ativo
  const lastKnown = {}; // investmentId -> {invested, value}
  const assetSeries = {}; // investmentId -> [pontos]
  const consolidatedSeries = [];
  selectedIds.forEach(id => { assetSeries[id] = []; });

  dates.forEach(date => {
    relevantMovs.filter(m => m.date === date).forEach(m => {
      lastKnown[m.investmentId] = { invested: m.resultingInvested, value: m.resultingValue };
    });

    let sumInvested = 0;
    let sumValue = 0;
    selectedIds.forEach(id => {
      const pos = lastKnown[id];
      if (!pos) {
        // Ativo ainda não existia nessa data: linha começa só no primeiro movimento
        assetSeries[id].push(null);
        return;
      }
      sumInvested += pos.invested;
      sumValue += pos.value;
      if (isRentab) {
        assetSeries[id].push(pos.invested > 0 ? ((pos.value / pos.invested) - 1) * 100 : 0);
      } else {
        assetSeries[id].push(pos.value);
      }
    });

    if (isRentab) {
      consolidatedSeries.push(sumInvested > 0 ? ((sumValue / sumInvested) - 1) * 100 : 0);
    } else {
      consolidatedSeries.push(sumValue);
    }
  });

  const fewPoints = dates.length < 3;
  const datasets = selectedAssets.map(asset => ({
    label: asset.name,
    data: assetSeries[asset.id],
    borderColor: asset.color,
    backgroundColor: 'transparent',
    pointRadius: fewPoints ? 3 : 0,
    borderWidth: 2,
    tension: 0.3,
    spanGaps: false
  }));

  // Linha de consolidado (soma dos selecionados) — só faz sentido com 2+ ativos
  const showConsolidated = portfolioChartShowConsolidated && selectedAssets.length >= 2;
  if (showConsolidated) {
    datasets.push({
      label: selectedAssets.length === appState.investments.length ? 'Consolidado (carteira total)' : 'Consolidado (selecionados)',
      data: consolidatedSeries,
      borderColor: '#323B43',
      backgroundColor: 'rgba(50, 59, 67, 0.06)',
      borderDash: [6, 4],
      borderWidth: 2.5,
      pointRadius: fewPoints ? 3 : 0,
      fill: !isRentab,
      tension: 0.3
    });
  }

  const ctx = document.getElementById('chart-portfolio-evolution').getContext('2d');
  if (chartPortfolioEvolution) chartPortfolioEvolution.destroy();

  chartPortfolioEvolution = new Chart(ctx, {
    type: 'line',
    data: {
      labels: dates.map(d => formatDate(d)),
      datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { font: { family: 'Inter', size: 10 }, boxWidth: 10 } },
        tooltip: {
          callbacks: {
            label: (item) => `${item.dataset.label}: ${isRentab ? `${item.parsed.y >= 0 ? '+' : ''}${item.parsed.y.toFixed(2)}%` : formatCurrency(item.parsed.y)}`
          }
        }
      },
      scales: {
        y: {
          ticks: {
            callback: value => isRentab ? `${value}%` : 'R$ ' + value.toLocaleString('pt-BR')
          }
        },
        x: { ticks: { maxTicksLimit: 6 } }
      }
    }
  });

  note.innerText = isRentab
    ? 'Rentabilidade acumulada de cada ativo (valor atual sobre o capital investido), permitindo comparar desempenhos de ativos de tamanhos diferentes. A linha tracejada é o consolidado dos ativos selecionados.'
    : 'Valor de cada ativo ao longo do tempo, com uma linha por ativo. A linha tracejada é a soma (consolidado) dos ativos selecionados.';
}

// --- INVESTMENTS: ECONOMIC INDICES (Selic, IPCA, Ibovespa) ---
async function fetchBcbSeries(code, count) {
  const res = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${code}/dados/ultimos/${count}?formato=json`);
  if (!res.ok) throw new Error(`BCB série ${code} respondeu ${res.status}`);
  return res.json();
}

// Composição de taxas mensais (%) em um único percentual acumulado
function compoundRates(percentValues) {
  const factor = percentValues.reduce((acc, v) => acc * (1 + v / 100), 1);
  return (factor - 1) * 100;
}

function parseBcbDate(dataStr) {
  // formato dd/mm/aaaa
  const [d, m, y] = dataStr.split('/');
  return new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10));
}

async function fetchEconomicIndices() {
  const label = document.getElementById('indices-updated-label');
  label.innerText = 'Atualizando...';

  const loadingHtml = '<p class="text-xs text-later-gray text-center py-3"><i class="fa-solid fa-circle-notch fa-spin mr-1"></i> Carregando...</p>';
  document.getElementById('top-stocks-list').innerHTML = loadingHtml;
  document.getElementById('top-fiis-list').innerHTML = loadingHtml;
  document.getElementById('trend-list').innerHTML = loadingHtml;
  document.getElementById('top-fixed-list').innerHTML = loadingHtml;
  document.getElementById('market-guidance-list').innerHTML = loadingHtml;

  const currentYear = new Date().getFullYear();

  // --- Selic ---
  try {
    const [meta] = await fetchBcbSeries(432, 1);
    const monthlySeries = await fetchBcbSeries(4390, 14);

    const selicMeta = parseFloat(meta.valor);
    const lastMonth = parseFloat(monthlySeries[monthlySeries.length - 1].valor);
    const yearToDate = monthlySeries
      .filter(item => parseBcbDate(item.data).getFullYear() === currentYear)
      .map(item => parseFloat(item.valor));

    appState.economicIndices.selic = {
      meta: selicMeta,
      month: lastMonth,
      year: compoundRates(yearToDate)
    };
  } catch (err) {
    console.error('Erro ao buscar Selic (BCB):', err);
    appState.economicIndices.selic = { meta: null, month: null, year: null };
  }

  // --- IPCA ---
  try {
    const monthlySeries = await fetchBcbSeries(433, 14);

    const lastMonth = parseFloat(monthlySeries[monthlySeries.length - 1].valor);
    const yearToDate = monthlySeries
      .filter(item => parseBcbDate(item.data).getFullYear() === currentYear)
      .map(item => parseFloat(item.valor));
    const last12 = monthlySeries.slice(-12).map(item => parseFloat(item.valor));

    appState.economicIndices.ipca = {
      month: lastMonth,
      year: compoundRates(yearToDate),
      last12m: compoundRates(last12)
    };
  } catch (err) {
    console.error('Erro ao buscar IPCA (BCB):', err);
    appState.economicIndices.ipca = { month: null, year: null, last12m: null };
  }

  // --- Ibovespa (via brapi.dev, requer chave gratuita) ---
  if (BRAPI_TOKEN) {
    try {
      // O plano gratuito da brapi.dev limita o histórico a no máximo 3 meses.
      const res = await fetch(`https://brapi.dev/api/quote/%5EBVSP?range=3mo&interval=1d&token=${BRAPI_TOKEN}`);
      if (!res.ok) throw new Error(`brapi.dev respondeu ${res.status}`);
      const json = await res.json();
      const quote = json.results && json.results[0];
      if (quote) {
        let periodChange = null;
        if (quote.historicalDataPrice && quote.historicalDataPrice.length > 0) {
          const hist = quote.historicalDataPrice;
          const oldestClose = hist[0].close;
          periodChange = ((quote.regularMarketPrice - oldestClose) / oldestClose) * 100;
        }
        appState.economicIndices.ibov = {
          points: quote.regularMarketPrice,
          day: quote.regularMarketChangePercent,
          year: periodChange
        };
      }
    } catch (err) {
      console.error('Erro ao buscar Ibovespa (brapi.dev):', err);
      appState.economicIndices.ibov = { points: null, day: null, year: null };
    }
  }

  appState.economicIndices.updatedAt = new Date().toISOString();

  // --- Destaques do mercado (Top 3 ações e FIIs do dia, via brapi.dev) ---
  await fetchMarketHighlights();

  renderEconomicIndices();
  if (appState.activeInvestTab === 'simulator') {
    runProjectionSimulation();
    runGoalSimulation();
    renderGoalTracking();
  }
  saveStateToStorage();
}

// --- DESTAQUES DO MERCADO (Top 3 Ações / FIIs / Renda Fixa) ---
// Busca os ativos mais negociados da B3 (para evitar papéis sem liquidez) e ranqueia
// pela alta do dia. Em seguida busca o histórico de 1 mês de cada um para marcar
// possíveis tendências de alta. Tudo meramente informativo, sem recomendação.
async function fetchTopAssets(type, count) {
  const res = await fetch(`https://brapi.dev/api/quote/list?type=${type}&sortBy=volume&sortOrder=desc&limit=100&token=${BRAPI_TOKEN}`);
  if (!res.ok) throw new Error(`brapi.dev list respondeu ${res.status}`);
  const json = await res.json();

  return (json.stocks || [])
    // Remove o mercado fracionário (sufixo F após o número) e papéis sem cotação válida
    .filter(s => s.stock && !/\dF$/.test(s.stock) && typeof s.change === 'number' && s.close > 0)
    .sort((a, b) => b.change - a.change)
    .slice(0, count)
    .map(s => ({
      ticker: s.stock,
      name: s.name || s.stock,
      price: s.close,
      changeDay: s.change,
      changeMonth: null,
      volume: s.volume || 0
    }));
}

// Variação percentual do último mês de um ticker (o plano gratuito da brapi.dev
// permite apenas 1 ticker por requisição de histórico).
async function fetchMonthChange(ticker) {
  try {
    const res = await fetch(`https://brapi.dev/api/quote/${encodeURIComponent(ticker)}?range=1mo&interval=1d&token=${BRAPI_TOKEN}`);
    if (!res.ok) return null;
    const json = await res.json();
    const quote = json.results && json.results[0];
    const hist = quote && quote.historicalDataPrice;
    if (!hist || hist.length < 2 || !hist[0].close) return null;
    return ((quote.regularMarketPrice - hist[0].close) / hist[0].close) * 100;
  } catch (err) {
    return null;
  }
}

async function fetchMarketHighlights() {
  if (!BRAPI_TOKEN) return;

  try {
    // Busca 6 candidatos por classe: os 3 primeiros viram o "Top 3 do Dia" e todos
    // entram na análise de tendência (alta no dia + alta acumulada de 1 mês).
    const [stockCandidates, fiiCandidates] = await Promise.all([
      fetchTopAssets('stock', 6),
      fetchTopAssets('fund', 6)
    ]);

    const allCandidates = [
      ...stockCandidates.map(a => ({ ...a, type: 'acao' })),
      ...fiiCandidates.map(a => ({ ...a, type: 'fii' }))
    ];

    // Tendência de 1 mês de cada candidato, em paralelo
    const monthChanges = await Promise.all(
      allCandidates.map(a => fetchMonthChange(a.ticker))
    );
    allCandidates.forEach((asset, i) => {
      asset.changeMonth = monthChanges[i];
    });

    // Expectativa de alta: sobe no dia E no mês, ranqueado pela força do movimento mensal
    const trends = allCandidates
      .filter(a => a.changeMonth !== null && a.changeMonth > 0 && a.changeDay > 0)
      .sort((a, b) => b.changeMonth - a.changeMonth)
      .slice(0, 5);

    appState.marketHighlights = {
      updatedAt: new Date().toISOString(),
      stocks: allCandidates.filter(a => a.type === 'acao').slice(0, 3),
      fiis: allCandidates.filter(a => a.type === 'fii').slice(0, 3),
      trends
    };
  } catch (err) {
    console.error('Erro ao buscar destaques do mercado (brapi.dev):', err);
  }
}

// Referências de renda fixa calculadas com as taxas reais do dia (Selic/CDI e IPCA).
// A API pública do Tesouro Direto foi descontinuada, então usamos as condições
// típicas de mercado aplicadas sobre os índices oficiais do Banco Central.
function buildFixedIncomeHighlights() {
  const selic = appState.economicIndices.selic.meta;
  const ipca12 = appState.economicIndices.ipca.last12m;
  if (selic === null || selic === undefined) return [];

  const cdi = Math.max(selic - 0.1, 0);
  const options = [
    {
      label: 'CDB 110% do CDI',
      rate: cdi * 1.10,
      icon: 'fa-building-columns',
      note: 'Bancos médios costumam pagar de 100% a 120% do CDI. IR regressivo (22,5% a 15%).'
    },
    {
      label: 'Tesouro Selic (100% Selic)',
      rate: selic,
      icon: 'fa-landmark',
      note: 'Menor risco do mercado e liquidez diária — ideal para reserva de emergência.'
    },
    {
      label: 'LCI/LCA 90% do CDI (isenta de IR)',
      rate: cdi * 0.90,
      icon: 'fa-seedling',
      note: `Isenta de IR: equivale a ~${(cdi * 0.90 / 0.85).toFixed(1)}% a.a. de um CDB tributado.`
    }
  ];

  if (ipca12 !== null && ipca12 !== undefined) {
    options.push({
      label: 'Tesouro IPCA+ (inflação + ~6%)',
      rate: ipca12 + 6,
      icon: 'fa-tags',
      note: 'Protege da inflação no longo prazo. Taxa real típica recente de ~6% a.a.'
    });
  }

  return options.sort((a, b) => b.rate - a.rate).slice(0, 3);
}

// --- INVESTMENTS: SIMULATOR (Projeção & Meta) ---
function getReferenceRate(type, customValue) {
  const idx = appState.economicIndices;
  switch (type) {
    case 'selic':
      return idx.selic.meta ?? 14.25;
    case 'ipca':
      return (idx.ipca.last12m ?? 4.5) + 6;
    case 'poupanca': {
      const selic = idx.selic.meta ?? 14.25;
      return selic > 8.5 ? selic * 0.7 : selic + 0.5;
    }
    case 'variavel':
      // Média histórica de longo prazo do Ibovespa (nominal), meramente ilustrativa.
      return 12;
    case 'custom':
      return customValue || 0;
    default:
      return 0;
  }
}

function futureValueMonthly(monthlySave, annualRatePct, months) {
  const monthlyRate = Math.pow(1 + annualRatePct / 100, 1 / 12) - 1;
  let fv = 0;
  for (let i = 0; i < months; i++) {
    fv = (fv + monthlySave) * (1 + monthlyRate);
  }
  return fv;
}

function runProjectionSimulation() {
  const rateTypeEl = document.getElementById('sim2-rate-type');
  if (!rateTypeEl) return;

  const monthly = parseFloat(document.getElementById('sim2-monthly').value) || 0;
  const years = parseFloat(document.getElementById('sim2-years').value) || 0;
  const rateType = rateTypeEl.value;
  const customRate = parseFloat(document.getElementById('sim2-custom-rate').value) || 0;

  document.getElementById('sim2-custom-rate-box').classList.toggle('hidden', rateType !== 'custom');

  const annualRate = getReferenceRate(rateType, customRate);
  const months = Math.round(years * 12);
  const finalValue = futureValueMonthly(monthly, annualRate, months);
  const invested = monthly * months;
  const profit = finalValue - invested;

  const rateLabels = {
    selic: 'Renda Fixa Pós-Fixada',
    ipca: 'Renda Fixa Atrelada à Inflação',
    poupanca: 'Poupança',
    variavel: 'Renda Variável (histórico)',
    custom: 'Taxa Personalizada'
  };
  document.getElementById('sim2-rate-used').innerText =
    `Taxa considerada: ${annualRate.toFixed(2)}% ao ano (${rateLabels[rateType] || ''})`;

  document.getElementById('sim2-final-value').innerText = formatCurrency(finalValue);
  document.getElementById('sim2-invested-total').innerText = formatCurrency(invested);
  document.getElementById('sim2-profit-total').innerText = formatCurrency(profit);
}

function runGoalSimulation() {
  const monthlyEl = document.getElementById('sim3-monthly');
  if (!monthlyEl) return;

  const monthly = parseFloat(monthlyEl.value) || 0;
  const years = parseFloat(document.getElementById('sim3-years').value) || 0;
  const goal = parseFloat(document.getElementById('sim3-goal').value) || 0;
  const months = Math.round(years * 12);
  const invested = monthly * months;

  const options = [
    { key: 'selic', label: 'Renda Fixa Pós-Fixada (Selic/CDI)', icon: 'fa-landmark' },
    { key: 'ipca', label: 'Renda Fixa Atrelada à Inflação (IPCA+)', icon: 'fa-tags' },
    { key: 'poupanca', label: 'Poupança', icon: 'fa-piggy-bank' },
    { key: 'variavel', label: 'Renda Variável (Ações/Ibovespa)', icon: 'fa-chart-line' }
  ];

  const list = document.getElementById('sim3-options-list');
  list.innerHTML = '';

  options
    .map(opt => {
      const rate = getReferenceRate(opt.key);
      const finalValue = futureValueMonthly(monthly, rate, months);
      return { ...opt, rate, finalValue, reaches: finalValue >= goal };
    })
    .sort((a, b) => b.finalValue - a.finalValue)
    .forEach(opt => {
      const diff = opt.finalValue - goal;
      const row = document.createElement('div');
      row.className = "bg-luxo-surface p-4 rounded-2xl border border-slate-100";
      row.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-3">
            <span class="w-10 h-10 rounded-xl ${opt.reaches ? 'bg-later-teal/10 text-later-teal' : 'bg-later-pink/10 text-later-pink'} flex items-center justify-center"><i class="fa-solid ${opt.icon}"></i></span>
            <div>
              <p class="text-sm font-bold text-later-navy">${opt.label}</p>
              <p class="text-[10px] text-later-gray">Taxa considerada: ${opt.rate.toFixed(2)}% a.a.</p>
            </div>
          </div>
          <span class="text-[10px] font-bold px-2 py-1 rounded-full ${opt.reaches ? 'bg-later-teal/10 text-later-teal' : 'bg-later-pink/10 text-later-pink'}">${opt.reaches ? 'Atinge a meta' : 'Não atinge'}</span>
        </div>
        <div class="grid grid-cols-2 gap-2 mt-3 pt-3 border-t border-slate-100 text-center">
          <div>
            <p class="text-[10px] font-bold text-later-gray uppercase">Valor Projetado</p>
            <p class="text-sm font-extrabold text-later-navy">${formatCurrency(opt.finalValue)}</p>
          </div>
          <div>
            <p class="text-[10px] font-bold text-later-gray uppercase">${opt.reaches ? 'Excedente' : 'Faltaria'}</p>
            <p class="text-sm font-extrabold ${opt.reaches ? 'text-later-teal' : 'text-later-pink'}">${formatCurrency(Math.abs(diff))}</p>
          </div>
        </div>
        <button type="button" class="btn-adopt-goal-option w-full mt-3 py-2.5 rounded-xl border-2 border-later-purple text-later-purple font-bold text-xs hover:bg-later-purple/5 transition-all"
          data-category="${opt.key}" data-label="${opt.label}" data-rate="${opt.rate}"
          data-monthly="${monthly}" data-months="${months}" data-goal="${goal}">
          <i class="fa-solid fa-bullseye"></i> Adotar esta Opção como Meta
        </button>
      `;
      list.appendChild(row);
    });

  const investedNote = document.createElement('p');
  investedNote.className = "text-[10px] text-later-gray italic";
  investedNote.innerText = `Total investido no período (sem rendimento): ${formatCurrency(invested)}.`;
  list.appendChild(investedNote);
}

function renderEconomicIndices() {
  const idx = appState.economicIndices;
  const pct = (v) => v === null || v === undefined || isNaN(v) ? '--%' : `${v.toFixed(2)}%`;

  document.getElementById('idx-selic-meta').innerText = pct(idx.selic.meta);
  document.getElementById('idx-selic-month').innerText = pct(idx.selic.month);
  document.getElementById('idx-selic-year').innerText = pct(idx.selic.year);

  document.getElementById('idx-ipca-month').innerText = pct(idx.ipca.month);
  document.getElementById('idx-ipca-year').innerText = pct(idx.ipca.year);
  document.getElementById('idx-ipca-12m').innerText = pct(idx.ipca.last12m);

  const ibovNote = document.getElementById('idx-ibov-note');
  if (!BRAPI_TOKEN) {
    document.getElementById('idx-ibov-points').innerText = '--';
    document.getElementById('idx-ibov-day').innerText = '--%';
    document.getElementById('idx-ibov-year').innerText = '--%';
    ibovNote.innerText = 'Para ver a cotação do Ibovespa, configure uma chave gratuita em brapi.dev (variável BRAPI_TOKEN em app.js).';
    ibovNote.classList.remove('hidden');
  } else if (idx.ibov.points === null) {
    document.getElementById('idx-ibov-points').innerText = '--';
    document.getElementById('idx-ibov-day').innerText = '--%';
    document.getElementById('idx-ibov-year').innerText = '--%';
    ibovNote.innerText = 'Não foi possível carregar a cotação do Ibovespa agora. Tente atualizar novamente.';
    ibovNote.classList.remove('hidden');
  } else {
    document.getElementById('idx-ibov-points').innerText = Math.round(idx.ibov.points).toLocaleString('pt-BR');
    document.getElementById('idx-ibov-day').innerText = pct(idx.ibov.day);
    document.getElementById('idx-ibov-year').innerText = pct(idx.ibov.year);
    ibovNote.classList.add('hidden');
  }

  if (idx.updatedAt) {
    const d = new Date(idx.updatedAt);
    document.getElementById('indices-updated-label').innerText =
      `Atualizado em ${d.toLocaleDateString('pt-BR')} às ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  }

  renderMarketHighlights();
}

// --- RENDER: DESTAQUES DO MERCADO ---
function renderAssetHighlightRow(asset) {
  const pctBadge = (v) => {
    if (v === null || v === undefined || isNaN(v)) return '';
    const up = v >= 0;
    return `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${up ? 'bg-later-teal/10 text-emerald-600' : 'bg-later-pink/10 text-red-500'}"><i class="fa-solid ${up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'} mr-1"></i>${up ? '+' : ''}${v.toFixed(2)}%</span>`;
  };

  // Marcação de possível tendência: alta no dia E no acumulado de 1 mês
  const isTrend = asset.changeMonth !== null && asset.changeMonth > 0 && asset.changeDay > 0;
  const trendTag = isTrend
    ? `<span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-later-purple/10 text-later-purple"><i class="fa-solid fa-fire mr-1"></i>Possível tendência de alta</span>`
    : '';
  const monthText = asset.changeMonth !== null && asset.changeMonth !== undefined && !isNaN(asset.changeMonth)
    ? `1 mês: ${asset.changeMonth >= 0 ? '+' : ''}${asset.changeMonth.toFixed(2)}%`
    : '1 mês: --';

  return `
    <div class="p-3 rounded-2xl border border-slate-100 bg-slate-50/50">
      <div class="flex justify-between items-center gap-2">
        <div class="min-w-0">
          <p class="text-sm font-extrabold text-later-navy">${asset.ticker}</p>
          <p class="text-[10px] text-later-gray truncate">${asset.name}</p>
        </div>
        <div class="text-right shrink-0">
          <p class="text-sm font-extrabold text-later-navy">${formatCurrency(asset.price)}</p>
          <p class="text-[10px] text-later-gray">${monthText}</p>
        </div>
      </div>
      <div class="flex items-center gap-1.5 mt-2 flex-wrap">
        ${pctBadge(asset.changeDay)}
        ${trendTag}
      </div>
    </div>`;
}

// Classificação da força da tendência mensal, usada como direcionamento visual
function trendStrength(changeMonth) {
  if (changeMonth >= 10) return { label: 'Expectativa forte de alta', cls: 'bg-later-purple text-[#1c1c1c]', icon: 'fa-fire' };
  if (changeMonth >= 5) return { label: 'Tendência de alta consistente', cls: 'bg-later-purple/10 text-later-purple', icon: 'fa-arrow-trend-up' };
  return { label: 'Alta moderada no mês', cls: 'bg-later-blue/10 text-later-blue', icon: 'fa-arrow-up' };
}

function renderTrendRow(asset, position) {
  const strength = trendStrength(asset.changeMonth);
  const typeChip = asset.type === 'fii'
    ? '<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-later-yellow/15 text-amber-600">FII</span>'
    : '<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-later-blue/15 text-later-blue">Ação</span>';

  return `
    <div class="p-3 rounded-2xl border border-slate-100 bg-slate-50/50">
      <div class="flex justify-between items-center gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-7 h-7 rounded-lg bg-later-purple/10 text-later-purple flex items-center justify-center text-[10px] font-extrabold shrink-0">${position}º</span>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <p class="text-sm font-extrabold text-later-navy">${asset.ticker}</p>
              ${typeChip}
            </div>
            <p class="text-[10px] text-later-gray truncate">${asset.name}</p>
          </div>
        </div>
        <div class="text-right shrink-0">
          <p class="text-sm font-extrabold text-emerald-600">+${asset.changeMonth.toFixed(2)}% <span class="text-[9px] font-bold text-later-gray">no mês</span></p>
          <p class="text-[10px] text-later-gray">Hoje: +${asset.changeDay.toFixed(2)}% • ${formatCurrency(asset.price)}</p>
        </div>
      </div>
      <div class="mt-2">
        <span class="text-[9px] font-bold px-2 py-0.5 rounded-full ${strength.cls}"><i class="fa-solid ${strength.icon} mr-1"></i>${strength.label}</span>
      </div>
    </div>`;
}

// Leitura educativa do cenário (juros, inflação e bolsa) para orientar o usuário.
// Sempre genérica — nunca recomendação individual de compra/venda.
function buildMarketGuidance() {
  const idx = appState.economicIndices;
  const guidance = [];
  const selic = idx.selic.meta;
  const ipca12 = idx.ipca.last12m;
  const ibov3m = idx.ibov.year;

  if (selic !== null && selic !== undefined) {
    if (selic >= 12) {
      guidance.push({
        icon: 'fa-landmark',
        text: `Com a Selic em <strong>${selic.toFixed(2)}% a.a.</strong>, a renda fixa pós-fixada (Tesouro Selic, CDBs atrelados ao CDI) paga muito bem com baixo risco — cenário favorável para reserva de emergência e para a parte conservadora da carteira.`
      });
    } else if (selic <= 8) {
      guidance.push({
        icon: 'fa-landmark',
        text: `Com a Selic em <strong>${selic.toFixed(2)}% a.a.</strong> (patamar baixo), a renda fixa pós-fixada rende menos — historicamente é quando renda variável e fundos imobiliários ganham mais atratividade, para quem aceita risco.`
      });
    } else {
      guidance.push({
        icon: 'fa-landmark',
        text: `Selic em <strong>${selic.toFixed(2)}% a.a.</strong>: patamar intermediário — vale equilibrar renda fixa pós-fixada com outras classes, conforme seu perfil.`
      });
    }
  }

  if (selic !== null && selic !== undefined && ipca12 !== null && ipca12 !== undefined) {
    const realRate = ((1 + selic / 100) / (1 + ipca12 / 100) - 1) * 100;
    guidance.push({
      icon: 'fa-scale-balanced',
      text: `Juro real (Selic descontada a inflação de 12 meses) em torno de <strong>${realRate.toFixed(1)}% a.a.</strong>${realRate >= 5 ? ' — historicamente elevado, o que também torna atrativos os títulos IPCA+ e prefixados de prazo mais longo.' : '.'}`
    });
  }

  if (ibov3m !== null && ibov3m !== undefined) {
    if (ibov3m > 5) {
      guidance.push({
        icon: 'fa-chart-line',
        text: `O Ibovespa acumula <strong>+${ibov3m.toFixed(1)}%</strong> nos últimos 3 meses — momento positivo para a bolsa. Se for aumentar exposição, entradas graduais (aportes mensais) ajudam a reduzir o risco de comprar no topo.`
      });
    } else if (ibov3m < -5) {
      guidance.push({
        icon: 'fa-chart-line',
        text: `O Ibovespa cai <strong>${ibov3m.toFixed(1)}%</strong> nos últimos 3 meses — momento de cautela na renda variável. Para objetivos de longo prazo, preços menores também podem ser oportunidade de acumulação gradual.`
      });
    } else {
      guidance.push({
        icon: 'fa-chart-line',
        text: `O Ibovespa está praticamente estável nos últimos 3 meses (<strong>${ibov3m >= 0 ? '+' : ''}${ibov3m.toFixed(1)}%</strong>) — sem tendência clara na bolsa no curto prazo.`
      });
    }
  }

  return guidance;
}

function renderMarketHighlights() {
  const stocksList = document.getElementById('top-stocks-list');
  const fiisList = document.getElementById('top-fiis-list');
  const trendList = document.getElementById('trend-list');
  const fixedList = document.getElementById('top-fixed-list');
  const guidanceList = document.getElementById('market-guidance-list');
  const mh = appState.marketHighlights;

  const emptyHtml = (msg) => `<p class="text-xs text-later-gray text-center py-3">${msg}</p>`;

  if (!BRAPI_TOKEN) {
    const tokenMsg = emptyHtml('Configure uma chave gratuita em brapi.dev (variável BRAPI_TOKEN em app.js) para ver os destaques.');
    stocksList.innerHTML = tokenMsg;
    fiisList.innerHTML = tokenMsg;
    trendList.innerHTML = tokenMsg;
  } else if (!mh.updatedAt) {
    const errMsg = emptyHtml('Não foi possível carregar os destaques agora. Tente atualizar novamente.');
    stocksList.innerHTML = errMsg;
    fiisList.innerHTML = errMsg;
    trendList.innerHTML = errMsg;
  } else {
    stocksList.innerHTML = mh.stocks.length > 0
      ? mh.stocks.map(renderAssetHighlightRow).join('')
      : emptyHtml('Sem dados de ações no momento.');
    fiisList.innerHTML = mh.fiis.length > 0
      ? mh.fiis.map(renderAssetHighlightRow).join('')
      : emptyHtml('Sem dados de FIIs no momento.');
    const trends = mh.trends || [];
    trendList.innerHTML = trends.length > 0
      ? trends.map((a, i) => renderTrendRow(a, i + 1)).join('')
      : emptyHtml('Nenhum ativo líquido com alta no dia e no mês agora — mercado sem tendência clara de alta no momento.');
  }

  const guidance = buildMarketGuidance();
  guidanceList.innerHTML = guidance.length > 0
    ? guidance.map(g => `
      <div class="bg-white/70 p-3 rounded-2xl flex items-start gap-2.5">
        <span class="text-later-purple pt-0.5 shrink-0"><i class="fa-solid ${g.icon}"></i></span>
        <p class="text-xs text-later-navy leading-relaxed">${g.text}</p>
      </div>`).join('') +
      '<p class="text-[9px] text-later-gray italic pt-1">Leitura automática e educativa do cenário — não é recomendação individual de investimento.</p>'
    : emptyHtml('Atualize os índices para gerar o direcionamento do momento.');

  const fixedOptions = buildFixedIncomeHighlights();
  fixedList.innerHTML = fixedOptions.length > 0
    ? fixedOptions.map((opt, i) => `
      <div class="p-3 rounded-2xl border border-slate-100 bg-slate-50/50">
        <div class="flex justify-between items-center gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-8 h-8 rounded-lg bg-later-teal/10 text-emerald-600 flex items-center justify-center text-xs shrink-0"><i class="fa-solid ${opt.icon}"></i></span>
            <p class="text-xs font-bold text-later-navy">${i + 1}º ${opt.label}</p>
          </div>
          <span class="text-sm font-extrabold text-emerald-600 shrink-0">${opt.rate.toFixed(2)}% a.a.</span>
        </div>
        <p class="text-[10px] text-later-gray mt-1.5 leading-snug">${opt.note}</p>
      </div>`).join('')
    : emptyHtml('Atualize os índices para calcular as referências de renda fixa.');
}

// --- INVESTMENTS: GOAL TRACKING (Meta de Investimento) ---
let pendingGoalAdoption = null;
let chartGoalTracking = null;

const goalCategoryLabels = {
  selic: 'Renda Fixa Pós-Fixada (Selic/CDI)',
  ipca: 'Renda Fixa Atrelada à Inflação (IPCA+)',
  poupanca: 'Poupança',
  variavel: 'Renda Variável (Ações/Ibovespa)',
  custom: 'Taxa Personalizada'
};

// Mapeia a categoria de referência do Simulador para o tipo de ativo usado na Carteira
const goalCategoryToInvestmentType = {
  selic: 'renda_fixa',
  ipca: 'renda_fixa',
  poupanca: 'renda_fixa',
  variavel: 'acoes',
  custom: 'outro'
};

function openAdoptGoalForm(payload) {
  pendingGoalAdoption = payload;
  const box = document.getElementById('adopt-goal-form-box');
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });

  document.getElementById('adopt-goal-asset-name').value = '';
  document.getElementById('adopt-goal-start-date').value = new Date().toISOString().split('T')[0];
  document.getElementById('adopt-goal-summary').innerText =
    `Aporte mensal: ${formatCurrency(payload.monthlyPlanned)} • Prazo: ${payload.months} meses • ` +
    `Categoria: ${goalCategoryLabels[payload.category] || payload.category} (${payload.initialRate.toFixed(2)}% a.a.) • ` +
    `Meta: ${formatCurrency(payload.goalValue)}`;
}

function closeAdoptGoalForm() {
  pendingGoalAdoption = null;
  document.getElementById('adopt-goal-form-box').classList.add('hidden');
}

async function confirmAdoptGoal() {
  if (!pendingGoalAdoption) return;
  const name = document.getElementById('adopt-goal-asset-name').value.trim();
  const startDate = document.getElementById('adopt-goal-start-date').value;

  if (!name || !startDate) {
    alert('Informe o nome do ativo e a data da aplicação.');
    return;
  }

  const goalRecord = {
    name,
    category: pendingGoalAdoption.category,
    customRate: pendingGoalAdoption.category === 'custom' ? pendingGoalAdoption.initialRate : null,
    initialRate: pendingGoalAdoption.initialRate,
    monthlyPlanned: pendingGoalAdoption.monthlyPlanned,
    months: pendingGoalAdoption.months,
    goalValue: pendingGoalAdoption.goalValue,
    startDate
  };

  if (supabaseClient && appState.user) {
    try {
      // Arquiva qualquer meta ativa anterior antes de criar uma nova (o ativo espelhado na Carteira é mantido)
      if (appState.investmentGoal) {
        await supabaseClient.from('investment_goals').update({ status: 'archived' }).eq('id', appState.investmentGoal.id);
      }
      const { data: newGoal, error } = await supabaseClient.from('investment_goals').insert({
        user_id: appState.user.id,
        name: goalRecord.name,
        category: goalRecord.category,
        custom_rate: goalRecord.customRate,
        initial_rate: goalRecord.initialRate,
        monthly_contribution: goalRecord.monthlyPlanned,
        months_target: goalRecord.months,
        goal_value: goalRecord.goalValue,
        start_date: goalRecord.startDate,
        status: 'active'
      }).select().single();
      if (error) {
        alert(`Não foi possível salvar a meta: ${error.message}`);
        return;
      }

      // Transfere o ativo simulado para compor a Carteira, vinculado a esta meta
      const { data: newInvestment, error: invError } = await supabaseClient.from('investments').insert({
        user_id: appState.user.id,
        name: goalRecord.name,
        type: goalCategoryToInvestmentType[goalRecord.category] || 'outro',
        invested_amount: 0,
        current_value: 0,
        date: goalRecord.startDate,
        goal_id: newGoal.id
      }).select().single();
      if (invError) {
        console.error('Erro ao criar ativo vinculado à meta:', invError.message);
      } else {
        const { error: movError } = await supabaseClient.from('investment_movements').insert({
          investment_id: newInvestment.id,
          user_id: appState.user.id,
          type: 'inicial',
          amount: 0,
          resulting_invested: 0,
          resulting_value: 0,
          movement_date: goalRecord.startDate
        });
        if (movError) console.error('Erro ao registrar histórico inicial do ativo:', movError.message);
      }

      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível salvar a meta agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    const newGoalId = Math.random().toString(36).substr(2, 9);
    appState.investmentGoal = { id: newGoalId, ...goalRecord };
    appState.investmentGoalLogs = [];

    const newInvestmentId = Math.random().toString(36).substr(2, 9);
    appState.investments.unshift({
      id: newInvestmentId,
      name: goalRecord.name,
      type: goalCategoryToInvestmentType[goalRecord.category] || 'outro',
      invested: 0,
      current: 0,
      date: goalRecord.startDate,
      goalId: newGoalId
    });
    appState.investmentMovements.push({
      id: Math.random().toString(36).substr(2, 9),
      investmentId: newInvestmentId,
      type: 'inicial',
      amount: 0,
      resultingInvested: 0,
      resultingValue: 0,
      date: goalRecord.startDate
    });
  }

  closeAdoptGoalForm();
  renderGoalTracking();
  renderPortfolio();
  saveStateToStorage();
}

async function archiveGoal() {
  if (!appState.investmentGoal) return;
  if (!confirm('Encerrar esta meta de investimento? O ativo continua na sua Carteira, mas o acompanhamento e o histórico de aportes da meta serão perdidos.')) return;

  if (supabaseClient && appState.user) {
    try {
      // Mantém o ativo na Carteira, apenas desvincula da meta antes de apagá-la
      await supabaseClient.from('investments').update({ goal_id: null }).eq('goal_id', appState.investmentGoal.id);
      await supabaseClient.from('investment_goals').delete().eq('id', appState.investmentGoal.id);
      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível encerrar a meta agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    appState.investments.forEach(inv => {
      if (inv.goalId === appState.investmentGoal.id) inv.goalId = null;
    });
  }

  appState.investmentGoal = null;
  appState.investmentGoalLogs = [];
  renderGoalTracking();
  renderPortfolio();
  saveStateToStorage();
}

async function submitGoalLog(monthRef, amount) {
  const goal = appState.investmentGoal;
  if (!goal) return;

  if (supabaseClient && appState.user) {
    try {
      const { error } = await supabaseClient.from('investment_goal_logs').upsert({
        goal_id: goal.id,
        user_id: appState.user.id,
        month_ref: monthRef,
        contributed_amount: amount
      }, { onConflict: 'goal_id,month_ref' });
      if (error) {
        alert(`Não foi possível registrar o aporte: ${error.message}`);
        return;
      }
      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível registrar o aporte agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    const existing = appState.investmentGoalLogs.find(l => l.monthRef === monthRef);
    if (existing) {
      existing.contributedAmount = amount;
    } else {
      appState.investmentGoalLogs.push({ id: Math.random().toString(36).substr(2, 9), monthRef, contributedAmount: amount });
    }
    appState.investmentGoalLogs.sort((a, b) => a.monthRef.localeCompare(b.monthRef));
  }

  await syncLinkedInvestmentWithGoal(goal, monthRef, amount);

  renderGoalTracking();
  renderPortfolio();
  saveStateToStorage();
}

// Mantém o ativo espelhado na Carteira em dia com os aportes registrados na Meta:
// recalcula capital investido e valor atual a partir do histórico completo de aportes.
async function syncLinkedInvestmentWithGoal(goal, monthRef, amount) {
  const linkedInvestment = appState.investments.find(i => i.goalId === goal.id);
  if (!linkedInvestment) return;

  const curve = computeGoalActualCurve(goal, appState.investmentGoalLogs);
  const newInvested = curve.totalContributed;
  const newCurrent = curve.actualNow;

  if (supabaseClient && appState.user) {
    try {
      const { error } = await supabaseClient.from('investments').update({
        invested_amount: newInvested,
        current_value: newCurrent
      }).eq('id', linkedInvestment.id);
      if (error) {
        console.error('Erro ao sincronizar ativo da meta na Carteira:', error.message);
        return;
      }
      // Remove qualquer movimento anterior deste mesmo mês/ativo (caso o usuário esteja reeditando o aporte)
      await supabaseClient.from('investment_movements')
        .delete()
        .eq('investment_id', linkedInvestment.id)
        .eq('movement_date', monthRef);

      const { error: movError } = await supabaseClient.from('investment_movements').insert({
        investment_id: linkedInvestment.id,
        user_id: appState.user.id,
        type: 'aporte',
        amount: amount,
        resulting_invested: newInvested,
        resulting_value: newCurrent,
        movement_date: monthRef
      });
      if (movError) console.error('Erro ao registrar movimento sincronizado:', movError.message);

      linkedInvestment.invested = newInvested;
      linkedInvestment.current = newCurrent;
      appState.investmentMovements = appState.investmentMovements.filter(
        m => !(m.investmentId === linkedInvestment.id && m.date === monthRef)
      );
      appState.investmentMovements.push({
        id: Math.random().toString(36).substr(2, 9),
        investmentId: linkedInvestment.id,
        type: 'aporte',
        amount,
        resultingInvested: newInvested,
        resultingValue: newCurrent,
        date: monthRef
      });
    } catch (networkErr) {
      console.error('Erro de rede ao sincronizar ativo da meta na Carteira:', networkErr);
    }
  } else {
    linkedInvestment.invested = newInvested;
    linkedInvestment.current = newCurrent;
    appState.investmentMovements = appState.investmentMovements.filter(
      m => !(m.investmentId === linkedInvestment.id && m.date === monthRef)
    );
    appState.investmentMovements.push({
      id: Math.random().toString(36).substr(2, 9),
      investmentId: linkedInvestment.id,
      type: 'aporte',
      amount,
      resultingInvested: newInvested,
      resultingValue: newCurrent,
      date: monthRef
    });
  }
}

function monthsBetween(startDateStr, endDate) {
  const start = new Date(startDateStr + 'T00:00:00');
  let months = (endDate.getFullYear() - start.getFullYear()) * 12 + (endDate.getMonth() - start.getMonth());
  if (endDate.getDate() < start.getDate()) months -= 1;
  return Math.max(0, months);
}

function monthRefForOffset(startDateStr, offsetMonths) {
  const start = new Date(startDateStr + 'T00:00:00');
  const d = new Date(start.getFullYear(), start.getMonth() + offsetMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

// Soma offsetMonths meses a uma data (YYYY-MM-DD), mantendo o dia quando possível.
// Usado para distribuir as parcelas de uma compra parcelada no cartão pelos meses seguintes.
function dateWithMonthOffset(dateStr, offsetMonths) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setMonth(d.getMonth() + offsetMonths);
  return d.toISOString().split('T')[0];
}

// Resolve o aporte mensal necessário para, partindo de currentBalance, atingir targetFV em N meses à taxa anual dada.
function solveRequiredMonthlyPayment(targetFV, currentBalance, annualRatePct, months) {
  if (months <= 0) return null;
  const monthlyRate = Math.pow(1 + annualRatePct / 100, 1 / 12) - 1;
  const futureOfBalance = currentBalance * Math.pow(1 + monthlyRate, months);
  const remaining = targetFV - futureOfBalance;
  if (monthlyRate === 0) return remaining / months;
  const annuityFactor = (1 + monthlyRate) * ((Math.pow(1 + monthlyRate, months) - 1) / monthlyRate);
  if (annuityFactor <= 0) return null;
  return remaining / annuityFactor;
}

// Simula, mês a mês, quantos meses são necessários para atingir goalValue partindo de currentBalance
// com aportes mensais constantes de monthlyContribution à taxa anual dada.
function simulateMonthsToGoal(currentBalance, monthlyContribution, annualRatePct, goalValue, maxMonths = 1200) {
  const monthlyRate = Math.pow(1 + annualRatePct / 100, 1 / 12) - 1;
  let fv = currentBalance;
  if (fv >= goalValue) return 0;
  for (let m = 1; m <= maxMonths; m++) {
    fv = (fv + monthlyContribution) * (1 + monthlyRate);
    if (fv >= goalValue) return m;
  }
  return null; // não atinge dentro do horizonte simulado
}

// Recalcula, a partir dos aportes mensais registrados, a curva real de uma meta
// (usada tanto para exibir o acompanhamento no Simulador quanto para sincronizar
// o ativo espelhado na Carteira).
function computeGoalActualCurve(goal, logs) {
  const today = new Date();
  const monthsElapsed = Math.min(monthsBetween(goal.startDate, today), goal.months);
  const currentRate = goal.category === 'custom' ? goal.customRate : getReferenceRate(goal.category, goal.customRate);

  const plannedCurve = [];
  for (let m = 0; m <= goal.months; m++) {
    plannedCurve.push(futureValueMonthly(goal.monthlyPlanned, goal.initialRate, m));
  }

  const monthlyRateCurrent = Math.pow(1 + currentRate / 100, 1 / 12) - 1;
  const actualCurve = [0];
  let running = 0;
  let totalContributed = 0;
  for (let m = 1; m <= monthsElapsed; m++) {
    const monthRef = monthRefForOffset(goal.startDate, m - 1);
    const log = logs.find(l => l.monthRef === monthRef);
    const contributed = log ? log.contributedAmount : 0;
    totalContributed += contributed;
    running = (running + contributed) * (1 + monthlyRateCurrent);
    actualCurve.push(running);
  }

  return {
    monthsElapsed,
    currentRate,
    plannedCurve,
    plannedNow: plannedCurve[monthsElapsed],
    actualCurve,
    actualNow: actualCurve[actualCurve.length - 1] || 0,
    totalContributed
  };
}

function renderGoalTracking() {
  const card = document.getElementById('goal-tracking-card');
  const goal = appState.investmentGoal;

  if (!goal) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');

  const {
    monthsElapsed, currentRate, plannedCurve, plannedNow, actualCurve, actualNow
  } = computeGoalActualCurve(goal, appState.investmentGoalLogs);

  // Nome / meta
  document.getElementById('goal-name-display').innerText = goal.name;
  document.getElementById('goal-meta-display').innerText =
    `${goalCategoryLabels[goal.category] || goal.category} • Início em ${formatDate(goal.startDate)} • Meta: ${formatCurrency(goal.goalValue)}`;
  document.getElementById('goal-month-progress').innerText = `${monthsElapsed}/${goal.months}`;
  document.getElementById('goal-planned-now').innerText = formatCurrency(plannedNow);
  document.getElementById('goal-actual-now').innerText = formatCurrency(actualNow);

  // Status badge
  const badge = document.getElementById('goal-status-badge');
  if (actualNow >= plannedNow * 1.02) {
    badge.innerText = 'Acima da Meta';
    badge.className = 'text-[10px] font-bold px-2 py-1 rounded-full bg-later-teal/10 text-later-teal';
  } else if (actualNow <= plannedNow * 0.98) {
    badge.innerText = 'Abaixo da Meta';
    badge.className = 'text-[10px] font-bold px-2 py-1 rounded-full bg-later-pink/10 text-later-pink';
  } else {
    badge.innerText = 'Na Meta';
    badge.className = 'text-[10px] font-bold px-2 py-1 rounded-full bg-later-purple/10 text-later-purple';
  }

  // Alertas: variação de taxa e novo prazo estimado
  const alertBox = document.getElementById('goal-alert-box');
  const alerts = [];
  const remainingMonths = goal.months - monthsElapsed;

  if (goal.category !== 'custom' && Math.abs(currentRate - goal.initialRate) > 0.05 && remainingMonths > 0) {
    const requiredMonthly = solveRequiredMonthlyPayment(goal.goalValue, actualNow, currentRate, remainingMonths);
    if (requiredMonthly !== null) {
      if (currentRate < goal.initialRate && requiredMonthly > goal.monthlyPlanned * 1.01) {
        alerts.push(
          `⚠️ A taxa de referência caiu de ${goal.initialRate.toFixed(2)}% para ${currentRate.toFixed(2)}% ao ano. ` +
          `Para continuar atingindo sua meta de ${formatCurrency(goal.goalValue)} no prazo original, o aporte mensal ` +
          `precisaria subir de ${formatCurrency(goal.monthlyPlanned)} para aproximadamente ${formatCurrency(requiredMonthly)}.`
        );
      } else if (currentRate > goal.initialRate && requiredMonthly < goal.monthlyPlanned * 0.99) {
        alerts.push(
          `✅ A taxa de referência subiu de ${goal.initialRate.toFixed(2)}% para ${currentRate.toFixed(2)}% ao ano. ` +
          `Mantendo o prazo original, você poderia reduzir o aporte mensal para aproximadamente ${formatCurrency(requiredMonthly)} ` +
          `e ainda atingir sua meta.`
        );
      }
    }
  }

  const lastLog = appState.investmentGoalLogs[appState.investmentGoalLogs.length - 1];
  if (lastLog && Math.abs(lastLog.contributedAmount - goal.monthlyPlanned) > Math.max(1, goal.monthlyPlanned * 0.05)) {
    const monthsToGoal = simulateMonthsToGoal(actualNow, lastLog.contributedAmount, currentRate, goal.goalValue);
    if (monthsToGoal !== null) {
      const newTotalMonths = monthsElapsed + monthsToGoal;
      if (newTotalMonths !== goal.months) {
        const diffMonths = newTotalMonths - goal.months;
        alerts.push(
          `${lastLog.contributedAmount > goal.monthlyPlanned ? '📈' : '📉'} Seu último aporte (${formatCurrency(lastLog.contributedAmount)}) ` +
          `foi diferente do planejado (${formatCurrency(goal.monthlyPlanned)}). Mantendo esse novo valor de aporte e a taxa atual, ` +
          `o prazo estimado passa a ser de ${newTotalMonths} meses ` +
          `(${diffMonths > 0 ? diffMonths + ' meses a mais' : Math.abs(diffMonths) + ' meses a menos'} que o planejado original de ${goal.months} meses).`
        );
      }
    } else {
      alerts.push(
        `⚠️ Com o último aporte registrado (${formatCurrency(lastLog.contributedAmount)}) e a taxa atual, não foi possível estimar ` +
        `o atingimento da meta dentro de um horizonte razoável. Considere revisar o valor do aporte.`
      );
    }
  }

  if (alerts.length > 0) {
    alertBox.innerHTML = alerts.map(a => `<p>${a}</p>`).join('<div class="my-2 border-t border-slate-200"></div>');
    alertBox.className = 'p-3 rounded-2xl text-xs leading-relaxed bg-later-yellow/10 text-later-navy space-y-1';
    alertBox.classList.remove('hidden');
  } else {
    alertBox.classList.add('hidden');
  }

  // Gráfico: Projeção Original x Acompanhamento Real
  const ctx = document.getElementById('chart-goal-tracking').getContext('2d');
  if (chartGoalTracking) chartGoalTracking.destroy();

  const labels = plannedCurve.map((_, m) => `Mês ${m}`);
  const actualData = plannedCurve.map((_, m) => (m <= monthsElapsed ? actualCurve[m] : null));

  chartGoalTracking = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Projeção Original',
          data: plannedCurve,
          borderColor: '#93A2FF',
          backgroundColor: 'transparent',
          borderDash: [4, 4],
          pointRadius: 0,
          tension: 0.3
        },
        {
          label: 'Seu Acompanhamento Real',
          data: actualData,
          borderColor: '#5D5CB0',
          backgroundColor: 'rgba(93, 92, 176, 0.1)',
          fill: true,
          pointRadius: 0,
          tension: 0.3
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { font: { family: 'Inter', size: 10 }, boxWidth: 10 } }
      },
      scales: {
        y: { ticks: { callback: value => 'R$ ' + value.toLocaleString('pt-BR') } },
        x: { ticks: { maxTicksLimit: 6 } }
      }
    }
  });

  // Formulário de aporte do mês atual
  const currentMonthRef = monthRefForOffset(goal.startDate, monthsElapsed > 0 ? monthsElapsed - 1 : 0);
  const currentLog = appState.investmentGoalLogs.find(l => l.monthRef === currentMonthRef);
  const monthLabel = new Date(currentMonthRef + 'T00:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  document.getElementById('goal-log-month-label').innerText = `Aporte de ${monthLabel}`;
  document.getElementById('goal-log-amount').value = currentLog ? currentLog.contributedAmount : goal.monthlyPlanned;
  document.getElementById('form-goal-log').dataset.monthRef = currentMonthRef;

  // Histórico de aportes
  const historyEl = document.getElementById('goal-log-history');
  historyEl.innerHTML = '';
  [...appState.investmentGoalLogs].reverse().slice(0, 6).forEach(log => {
    const row = document.createElement('div');
    row.className = "flex justify-between items-center text-xs py-1.5 border-b border-slate-50 last:border-0";
    const label = new Date(log.monthRef + 'T00:00:00').toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
    row.innerHTML = `<span class="text-later-gray capitalize">${label}</span><span class="font-bold text-later-navy">${formatCurrency(log.contributedAmount)}</span>`;
    historyEl.appendChild(row);
  });
}

// --- CREDIT CARDS ---
const expandedCardIds = new Set(); // cartões com o extrato mensal expandido na tela

function computeCardUsage(cardId) {
  const card = appState.creditCards.find(c => c.id === cardId);
  if (!card) return { limitTotal: 0, used: 0, available: 0 };

  let used = 0;
  appState.creditCardTransactions
    .filter(t => t.cardId === cardId)
    .forEach(t => {
      if (t.type === 'compra') used += t.amount;
      else if (t.type === 'pagamento') used -= t.amount;
    });
  used = Math.max(0, used);

  return { limitTotal: card.limitTotal, used, available: Math.max(0, card.limitTotal - used) };
}

let currentCardAction = null; // {cardId, action}

function openCardActionForm(cardId, action) {
  const card = appState.creditCards.find(c => c.id === cardId);
  if (!card) return;

  currentCardAction = { cardId, action };
  const box = document.getElementById('card-action-box');
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const usage = computeCardUsage(cardId);
  const descBox = document.getElementById('card-action-desc-box');
  const descInput = document.getElementById('card-action-desc');
  const amountLabel = document.getElementById('card-action-amount-label');
  const dateLabel = document.getElementById('card-action-date-label');
  const dateInput = document.getElementById('card-action-date');
  const note = document.getElementById('card-action-note');
  const installmentsBox = document.getElementById('card-action-installments-box');
  const installmentsSelect = document.getElementById('card-action-installments');

  document.getElementById('card-action-amount').value = '';
  dateInput.value = new Date().toISOString().split('T')[0];
  installmentsSelect.value = '1';

  if (action === 'compra') {
    document.getElementById('card-action-title').innerText = `Registrar Compra: ${card.name}`;
    descBox.classList.remove('hidden');
    descInput.value = '';
    descInput.placeholder = 'Ex: Compra no mercado, Assinatura streaming';
    amountLabel.innerText = 'Valor da Compra (R$)';
    dateLabel.innerText = 'Data da Compra';
    installmentsBox.classList.remove('hidden');
    note.innerText = `Limite disponível atual: ${formatCurrency(usage.available)}. Em compras parceladas, informe o valor total da compra — o limite é ocupado integralmente na hora, como no cartão físico.`;
  } else if (action === 'pagamento') {
    document.getElementById('card-action-title').innerText = `Pagar Fatura: ${card.name}`;
    descBox.classList.add('hidden');
    descInput.value = `Fatura Cartão: ${card.name}`;
    amountLabel.innerText = 'Valor da Fatura (R$)';
    dateLabel.innerText = 'Data de Vencimento';
    installmentsBox.classList.add('hidden');
    note.innerText = 'Esse valor libera o limite do cartão e é lançado automaticamente como despesa do mês (Gasto Variável) na aba Transações.';
  }
}

function closeCardActionForm() {
  currentCardAction = null;
  document.getElementById('card-action-box').classList.add('hidden');
}

async function confirmCardAction() {
  if (!currentCardAction) return;
  const { cardId, action } = currentCardAction;
  const card = appState.creditCards.find(c => c.id === cardId);
  if (!card) return;

  const amount = parseFloat(document.getElementById('card-action-amount').value) || 0;
  const date = document.getElementById('card-action-date').value;
  let description = document.getElementById('card-action-desc').value.trim();
  const installments = action === 'compra'
    ? Math.max(1, parseInt(document.getElementById('card-action-installments').value, 10) || 1)
    : 1;

  if (amount <= 0) {
    alert('Informe um valor maior que zero.');
    return;
  }
  if (!date) {
    alert('Informe a data.');
    return;
  }

  if (action === 'compra') {
    const usage = computeCardUsage(cardId);
    if (amount > usage.available) {
      alert(`Essa compra excede o limite disponível (${formatCurrency(usage.available)}).`);
      return;
    }
    if (!description) description = 'Compra no cartão';
  } else if (action === 'pagamento') {
    description = `Fatura Cartão: ${card.name}`;
  }

  // Compra parcelada: o valor total ocupa o limite imediatamente (como no cartão físico),
  // mas é registrado como N lançamentos de mesmo total, um por parcela/mês, para refletir
  // corretamente o valor de cada fatura futura.
  const entries = [];
  if (action === 'compra' && installments > 1) {
    let allocated = 0;
    const perInstallment = Math.round((amount / installments) * 100) / 100;
    for (let i = 0; i < installments; i++) {
      const isLast = i === installments - 1;
      const instAmount = isLast ? Math.round((amount - allocated) * 100) / 100 : perInstallment;
      allocated += instAmount;
      entries.push({
        description: `${description} (Parcela ${i + 1}/${installments})`,
        amount: instAmount,
        date: dateWithMonthOffset(date, i)
      });
    }
  } else {
    entries.push({ description, amount, date });
  }

  if (supabaseClient && appState.user) {
    try {
      const { error: cardTxError } = await supabaseClient.from('credit_card_transactions').insert(
        entries.map(entry => ({
          card_id: cardId,
          user_id: appState.user.id,
          type: action,
          description: entry.description,
          amount: entry.amount,
          date: entry.date
        }))
      );
      if (cardTxError) {
        alert(`Não foi possível registrar: ${cardTxError.message}`);
        return;
      }

      if (action === 'pagamento') {
        const { error: txError } = await supabaseClient.from('transactions').insert({
          user_id: appState.user.id,
          description,
          amount: -amount,
          category: 'variavel',
          date
        });
        if (txError) console.error('Erro ao lançar despesa da fatura:', txError.message);
      }

      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível registrar agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    entries.forEach(entry => {
      appState.creditCardTransactions.push({
        id: Math.random().toString(36).substr(2, 9),
        cardId,
        type: action,
        description: entry.description,
        amount: entry.amount,
        date: entry.date
      });
    });
    if (action === 'pagamento') {
      appState.transactions.unshift({
        id: Math.random().toString(36).substr(2, 9),
        description,
        amount: -amount,
        category: 'variavel',
        date
      });
    }
  }

  closeCardActionForm();
  renderCreditCards();
  updateUI();
  saveStateToStorage();
}

// Monta o extrato mensal (compras e pagamentos) de um cartão específico, no mesmo
// espírito de um extrato bancário: agrupado por mês, mais recente primeiro.
function buildCardStatementHtml(cardId) {
  const cardTxs = appState.creditCardTransactions.filter(t => t.cardId === cardId);
  if (cardTxs.length === 0) {
    return '<p class="text-xs text-later-gray text-center py-3">Nenhuma movimentação registrada neste cartão.</p>';
  }

  const months = groupByMonth(cardTxs);
  return months.map(group => {
    const monthCompras = group.items.filter(t => t.type === 'compra').reduce((s, t) => s + t.amount, 0);
    const monthPagamentos = group.items.filter(t => t.type === 'pagamento').reduce((s, t) => s + t.amount, 0);

    const rows = group.items.map(t => {
      const isPayment = t.type === 'pagamento';
      return `
        <div class="flex justify-between items-center gap-2 py-2 border-b border-slate-50 last:border-0">
          <div class="min-w-0">
            <p class="text-xs font-semibold text-later-navy truncate">${t.description}</p>
            <p class="text-[10px] text-later-gray">${formatDate(t.date)}</p>
          </div>
          <span class="text-xs font-extrabold shrink-0 ${isPayment ? 'text-later-teal' : 'text-later-navy'}">${isPayment ? '+' : '-'} ${formatCurrency(t.amount)}</span>
        </div>
      `;
    }).join('');

    return `
      <div>
        <div class="flex items-center justify-between px-1">
          <p class="text-[10px] font-extrabold text-later-navy uppercase tracking-wider">${group.label}</p>
          <p class="text-[10px] font-bold text-later-gray">- ${formatCurrency(monthCompras)} · + ${formatCurrency(monthPagamentos)}</p>
        </div>
        <div class="bg-slate-50 rounded-xl px-3">${rows}</div>
      </div>
    `;
  }).join('');
}

function renderCreditCards() {
  const list = document.getElementById('cards-list');
  const summaryCard = document.getElementById('cards-summary-card');
  list.innerHTML = '';

  if (appState.creditCards.length === 0) {
    summaryCard.classList.add('hidden');
    list.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhum cartão cadastrado.</p>';
    return;
  }
  summaryCard.classList.remove('hidden');

  let totalLimit = 0;
  let totalUsed = 0;

  appState.creditCards.forEach(card => {
    const usage = computeCardUsage(card.id);
    totalLimit += usage.limitTotal;
    totalUsed += usage.used;
    const usedPct = usage.limitTotal > 0 ? Math.min(100, (usage.used / usage.limitTotal) * 100) : 0;
    const barColor = usedPct >= 90 ? 'bg-later-pink' : usedPct >= 70 ? 'bg-later-yellow' : 'bg-later-purple';
    const isExpanded = expandedCardIds.has(card.id);

    const wrapper = document.createElement('div');
    wrapper.className = "bg-luxo-surface p-4 rounded-2xl border border-slate-100 space-y-3";
    wrapper.innerHTML = `
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-3">
          <span class="w-10 h-10 rounded-xl bg-later-purple/10 text-later-purple flex items-center justify-center"><i class="fa-solid fa-credit-card"></i></span>
          <div>
            <p class="text-sm font-bold text-later-navy">${card.name}</p>
            <p class="text-[10px] text-later-gray">${card.dueDay ? `Vencimento dia ${card.dueDay}` : 'Sem dia de vencimento definido'}</p>
          </div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button class="btn-edit-card text-slate-300 hover:text-later-purple p-1.5" data-id="${card.id}" title="Editar"><i class="fa-solid fa-pen"></i></button>
          <button class="btn-delete-card text-slate-300 hover:text-later-pink p-1.5" data-id="${card.id}" title="Excluir"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>

      <div>
        <div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
          <div class="h-2 ${barColor} rounded-full" style="width:${usedPct}%"></div>
        </div>
        <div class="grid grid-cols-3 gap-2 mt-2 text-center">
          <div>
            <p class="text-[10px] font-bold text-later-gray uppercase">Total</p>
            <p class="text-xs font-extrabold text-later-navy">${formatCurrency(usage.limitTotal)}</p>
          </div>
          <div>
            <p class="text-[10px] font-bold text-later-gray uppercase">Utilizado</p>
            <p class="text-xs font-extrabold text-later-pink">${formatCurrency(usage.used)}</p>
          </div>
          <div>
            <p class="text-[10px] font-bold text-later-gray uppercase">Disponível</p>
            <p class="text-xs font-extrabold text-later-teal">${formatCurrency(usage.available)}</p>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-1 pt-2 border-t border-slate-100">
        <button class="btn-card-action flex-1 text-later-purple hover:bg-later-purple/10 rounded-lg px-2 py-1.5 text-[10px] font-bold flex items-center justify-center gap-1" data-id="${card.id}" data-action="compra"><i class="fa-solid fa-cart-shopping"></i> Registrar Compra</button>
        <button class="btn-card-action flex-1 text-later-teal hover:bg-later-teal/10 rounded-lg px-2 py-1.5 text-[10px] font-bold flex items-center justify-center gap-1" data-id="${card.id}" data-action="pagamento"><i class="fa-solid fa-file-invoice-dollar"></i> Pagar Fatura</button>
      </div>

      <button class="btn-card-statement w-full text-center text-[10px] font-bold text-later-gray hover:text-later-purple py-1 flex items-center justify-center gap-1" data-id="${card.id}">
        <i class="fa-solid fa-chevron-${isExpanded ? 'up' : 'down'}"></i> ${isExpanded ? 'Ocultar' : 'Ver'} Extrato do Cartão
      </button>
      ${isExpanded ? `<div class="pt-1 border-t border-slate-100 space-y-2">${buildCardStatementHtml(card.id)}</div>` : ''}
    `;
    list.appendChild(wrapper);
  });

  document.getElementById('cards-total-limit').innerText = formatCurrency(totalLimit);
  document.getElementById('cards-total-used').innerText = formatCurrency(totalUsed);
  document.getElementById('cards-total-available').innerText = formatCurrency(Math.max(0, totalLimit - totalUsed));
}

// --- ONBOARDING LOGIC ---
// Reaplica o destaque visual de seleção a partir de appState.onboardingData, para que
// a resposta marcada nunca dependa só da classe CSS deixada pelo clique anterior.
function syncOnbSelections() {
  document.querySelectorAll('.onb-opt-btn').forEach(b => {
    b.classList.toggle('border-later-purple', b.getAttribute('data-val') === appState.onboardingData.objective);
    b.classList.toggle('bg-luxo-tint', b.getAttribute('data-val') === appState.onboardingData.objective);
  });
  document.querySelectorAll('.onb-risk-btn').forEach(b => {
    b.classList.toggle('border-later-purple', b.getAttribute('data-val') === appState.onboardingData.riskProfile);
    b.classList.toggle('bg-luxo-tint', b.getAttribute('data-val') === appState.onboardingData.riskProfile);
  });
  document.querySelectorAll('.onb-debt-btn').forEach(b => {
    const val = b.getAttribute('data-val') === 'true';
    b.classList.toggle('border-later-purple', val === appState.onboardingData.hasDebt);
    b.classList.toggle('bg-luxo-tint', val === appState.onboardingData.hasDebt);
  });
  document.querySelectorAll('.onb-months-btn').forEach(b => {
    b.classList.toggle('border-later-purple', parseInt(b.getAttribute('data-val'), 10) === appState.onboardingData.reserveMonths);
    b.classList.toggle('bg-luxo-tint', parseInt(b.getAttribute('data-val'), 10) === appState.onboardingData.reserveMonths);
  });
}

function showOnbStep(stepIndex) {
  onbSteps.forEach((step, idx) => {
    if (idx === stepIndex) {
      step.classList.remove('hidden');
    } else {
      step.classList.add('hidden');
    }
  });

  syncOnbSelections();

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

function setActiveTxTab(tab) {
  appState.currentTxTab = tab;
  const txTabButtons = {
    expense: document.getElementById('btn-tx-tab-expense'),
    income: document.getElementById('btn-tx-tab-income'),
    cards: document.getElementById('btn-tx-tab-cards')
  };
  Object.keys(txTabButtons).forEach(key => {
    txTabButtons[key].className = key === tab
      ? "flex-1 py-3 text-sm font-bold text-center rounded-xl bg-later-purple text-[#1c1c1c] transition-all"
      : "flex-1 py-3 text-sm font-bold text-center rounded-xl text-later-gray hover:bg-slate-50 transition-all";
  });
  document.getElementById('tx-panel-form').classList.toggle('hidden', tab === 'cards');
  document.getElementById('tx-panel-cards').classList.toggle('hidden', tab !== 'cards');
  if (tab !== 'cards') {
    appState.currentTxType = tab;
    document.getElementById('tx-category-box').classList.toggle('hidden', tab !== 'expense');
  } else {
    renderCreditCards();
  }
}

// --- EDIT / DELETE TRANSACTIONS (Receitas e Despesas) ---
function startEditTransaction(id) {
  const tx = appState.transactions.find(t => t.id === id);
  if (!tx) return;

  editingTransactionId = id;
  setActiveTxTab(tx.amount > 0 ? 'income' : 'expense');

  document.getElementById('tx-description').value = tx.description;
  document.getElementById('tx-amount').value = Math.abs(tx.amount);
  document.getElementById('tx-date').value = tx.date;
  if (tx.amount < 0) {
    document.getElementById('tx-category').value = tx.category;
  }

  document.getElementById('btn-submit-transaction').innerText = 'Salvar Alterações';
  document.getElementById('btn-cancel-edit-transaction').classList.remove('hidden');
  document.getElementById('form-add-transaction').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelEditTransaction() {
  editingTransactionId = null;
  document.getElementById('form-add-transaction').reset();
  document.getElementById('tx-date').value = new Date().toISOString().split('T')[0];
  document.getElementById('btn-submit-transaction').innerText = 'Salvar Transação';
  document.getElementById('btn-cancel-edit-transaction').classList.add('hidden');
}

async function deleteTransaction(id) {
  if (!confirm('Remover esta transação?')) return;

  if (supabaseClient && appState.user) {
    try {
      const { error } = await supabaseClient.from('transactions').delete().eq('id', id);
      if (error) {
        alert(`Não foi possível remover: ${error.message}`);
        return;
      }
      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível remover agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    appState.transactions = appState.transactions.filter(t => t.id !== id);
  }

  if (editingTransactionId === id) cancelEditTransaction();
  updateUI();
  saveStateToStorage();
}

// --- EDIT CREDIT CARD (limite, nome, dia de vencimento) ---
function startEditCard(id) {
  const card = appState.creditCards.find(c => c.id === id);
  if (!card) return;

  editingCardId = id;
  document.getElementById('card-name').value = card.name;
  document.getElementById('card-limit').value = card.limitTotal;
  document.getElementById('card-due-day').value = card.dueDay || '';

  document.getElementById('form-add-card-title').innerText = `Editar Cartão: ${card.name}`;
  document.getElementById('btn-submit-card').innerText = 'Salvar Alterações';
  document.getElementById('btn-cancel-edit-card').classList.remove('hidden');
  document.getElementById('form-add-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelEditCard() {
  editingCardId = null;
  document.getElementById('form-add-card').reset();
  document.getElementById('form-add-card-title').innerText = 'Adicionar Cartão de Crédito';
  document.getElementById('btn-submit-card').innerText = 'Adicionar Cartão';
  document.getElementById('btn-cancel-edit-card').classList.add('hidden');
}

// --- EDIT RECEITAS/GASTOS DO MÊS (ajuste manual no card do Resumo) ---
// Transações com essas categorias representam um ajuste (delta, pode ser positivo ou
// negativo) sobre o total de receitas/despesas, e por isso não entram no cálculo do
// Orçamento Inteligente 50/30/20 (que olha apenas para 'fixo'/'variavel'/'investimento').
const DASHBOARD_ADJUSTMENT_CATEGORY = {
  income: 'ajuste_receita',
  expense: 'ajuste_despesa'
};
const DASHBOARD_ADJUSTMENT_DESC = {
  income: 'Ajuste Manual de Receita',
  expense: 'Ajuste Manual de Despesa'
};

// --- HELPERS DE MÊS (agrupamento mensal de transações) ---
function monthKeyOf(dateStr) {
  return (dateStr || '').slice(0, 7); // 'YYYY-MM'
}

function currentMonthRef() {
  return new Date().toISOString().slice(0, 7);
}

const MONTH_SHORT_NAMES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

function monthRefLabel(monthRef) {
  const parts = (monthRef || '').split('-');
  if (parts.length < 2) return monthRef;
  const m = parseInt(parts[1], 10);
  return `${MONTH_SHORT_NAMES[m - 1] || parts[1]}/${parts[0]}`;
}

// Lista dos últimos N meses (incluindo o atual) como 'YYYY-MM', em ordem cronológica.
function lastNMonthRefs(n) {
  const refs = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    refs.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return refs;
}

// Agrupa uma lista de lançamentos por mês (mais recente primeiro), como um extrato
// bancário: cada grupo mantém os itens ordenados por data decrescente.
function groupByMonth(items) {
  const groups = new Map();
  items.forEach(item => {
    const key = monthKeyOf(item.date);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  return Array.from(groups.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([monthRef, monthItems]) => ({
      monthRef,
      label: monthRefLabel(monthRef),
      items: [...monthItems].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    }));
}

// Único ponto de cálculo dos totais financeiros, usado pelo Resumo, pela edição manual,
// pelos Relatórios e pelas Metas Mensais, para garantir que todos concordem sobre o que
// compõe cada total. Se monthRef ('YYYY-MM') for informado, considera apenas as
// transações daquele mês; sem monthRef, considera todas (acumulado).
function computeFinancialTotals(monthRef = null) {
  let totalIncome = 0;
  let totalExpense = 0;
  let fixedExpense = 0;
  let variableExpense = 0;
  let dailyExpense = 0;
  let leisureExpense = 0;
  let investmentExpense = 0;

  appState.transactions.forEach(tx => {
    if (monthRef && monthKeyOf(tx.date) !== monthRef) return;

    if (tx.category === DASHBOARD_ADJUSTMENT_CATEGORY.income) {
      totalIncome += tx.amount;
      return;
    }
    if (tx.category === DASHBOARD_ADJUSTMENT_CATEGORY.expense) {
      totalExpense += tx.amount;
      return;
    }
    if (tx.amount > 0) {
      totalIncome += tx.amount;
    } else {
      totalExpense += Math.abs(tx.amount);
      if (tx.category === 'fixo') fixedExpense += Math.abs(tx.amount);
      if (tx.category === 'variavel') variableExpense += Math.abs(tx.amount);
      if (tx.category === 'diario') dailyExpense += Math.abs(tx.amount);
      if (tx.category === 'lazer') leisureExpense += Math.abs(tx.amount);
      if (tx.category === 'investimento') investmentExpense += Math.abs(tx.amount);
    }
  });

  totalIncome = Math.max(0, totalIncome);
  totalExpense = Math.max(0, totalExpense);

  return { totalIncome, totalExpense, fixedExpense, variableExpense, dailyExpense, leisureExpense, investmentExpense };
}

function calcDashboardTotal(type) {
  // Os cards "Receitas do Mês" / "Gastos do Mês" refletem apenas o mês corrente.
  const totals = computeFinancialTotals(currentMonthRef());
  return type === 'income' ? totals.totalIncome : totals.totalExpense;
}

function openDashboardTotalEdit(type) {
  const box = document.getElementById(type === 'income' ? 'edit-income-box' : 'edit-expenses-box');
  const input = document.getElementById(type === 'income' ? 'edit-income-input' : 'edit-expenses-input');
  input.value = calcDashboardTotal(type).toFixed(2);
  box.classList.remove('hidden');
  input.focus();
}

function closeDashboardTotalEdit(type) {
  document.getElementById(type === 'income' ? 'edit-income-box' : 'edit-expenses-box').classList.add('hidden');
}

async function saveDashboardTotalEdit(type) {
  const input = document.getElementById(type === 'income' ? 'edit-income-input' : 'edit-expenses-input');
  const desiredTotal = parseFloat(input.value);
  if (isNaN(desiredTotal) || desiredTotal < 0) {
    alert('Digite um valor válido.');
    return;
  }

  const adjDescription = DASHBOARD_ADJUSTMENT_DESC[type];
  const adjCategory = DASHBOARD_ADJUSTMENT_CATEGORY[type];
  // O ajuste vale apenas para o mês corrente (os totais do Resumo agora são mensais),
  // então procura um ajuste já existente dentro do mês atual.
  const existingAdj = appState.transactions.find(tx =>
    tx.category === adjCategory && monthKeyOf(tx.date) === currentMonthRef()
  );

  const currentTotal = calcDashboardTotal(type);
  const otherTotal = currentTotal - (existingAdj ? existingAdj.amount : 0);
  const newAmount = desiredTotal - otherTotal;
  const today = new Date().toISOString().split('T')[0];

  if (supabaseClient && appState.user) {
    try {
      if (existingAdj) {
        const { error } = await supabaseClient.from('transactions')
          .update({ amount: newAmount, category: adjCategory, date: today })
          .eq('id', existingAdj.id);
        if (error) { alert(`Não foi possível salvar o ajuste: ${error.message}`); return; }
      } else {
        const { error } = await supabaseClient.from('transactions').insert({
          user_id: appState.user.id,
          description: adjDescription,
          amount: newAmount,
          category: adjCategory,
          date: today
        });
        if (error) { alert(`Não foi possível salvar o ajuste: ${error.message}`); return; }
      }
      await fetchUserDataFromSupabase();
    } catch (networkErr) {
      alert('Não foi possível salvar o ajuste agora. Verifique sua conexão com a internet.');
      return;
    }
  } else {
    if (existingAdj) {
      existingAdj.amount = newAmount;
      existingAdj.category = adjCategory;
      existingAdj.date = today;
    } else {
      appState.transactions.unshift({
        id: Math.random().toString(36).substr(2, 9),
        description: adjDescription,
        amount: newAmount,
        category: adjCategory,
        date: today
      });
    }
  }

  closeDashboardTotalEdit(type);
  updateUI();
  saveStateToStorage();
}

// --- UI UPDATERS & CALCULATORS ---
// Extrato de transações (Resumo), agrupado por mês como um extrato bancário —
// mês mais recente primeiro, com o total de entradas/saídas de cada mês.
function renderTransactionsStatement() {
  const txHistoryList = document.getElementById('tx-history-list');
  txHistoryList.innerHTML = '';
  if (appState.transactions.length === 0) {
    txHistoryList.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhuma transação cadastrada.</p>';
    return;
  }

  groupByMonth(appState.transactions).forEach(group => {
    let monthIncome = 0;
    let monthExpense = 0;
    group.items.forEach(tx => {
      if (tx.amount > 0) monthIncome += tx.amount;
      else monthExpense += Math.abs(tx.amount);
    });

    const header = document.createElement('div');
    header.className = "flex items-center justify-between px-1 pt-3 first:pt-0";
    header.innerHTML = `
      <p class="text-xs font-extrabold text-later-navy uppercase tracking-wider">${group.label}</p>
      <p class="text-[10px] font-bold text-later-gray">+ ${formatCurrency(monthIncome)} · - ${formatCurrency(monthExpense)}</p>
    `;
    txHistoryList.appendChild(header);

    group.items.forEach(tx => {
      const isIncome = tx.amount > 0;
      const color = isIncome ? 'text-later-teal' : 'text-later-navy';
      const icon = isIncome ? 'fa-arrow-trend-up text-later-teal bg-later-teal/10' : 'fa-arrow-trend-down text-later-pink bg-later-pink/10';
      const catText = tx.category === 'fixo' ? 'Custo Fixo' : tx.category === 'variavel' ? 'Gasto Variável' : tx.category === 'diario' ? 'Consumo Diário' : tx.category === 'lazer' ? 'Lazer' : tx.category === 'investimento' ? 'Investimento' : tx.category === 'ajuste_receita' ? 'Ajuste de Receita' : tx.category === 'ajuste_despesa' ? 'Ajuste de Despesa' : 'Receita';

      const row = document.createElement('div');
      row.className = "bg-luxo-surface p-4 rounded-2xl border border-slate-100 flex justify-between items-center gap-2";
      row.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <span class="w-10 h-10 rounded-xl flex items-center justify-center ${isIncome ? 'bg-later-teal/10' : 'bg-later-pink/10'} text-sm shrink-0"><i class="fa-solid ${icon}"></i></span>
          <div class="min-w-0">
            <p class="text-sm font-bold text-later-navy truncate">${tx.description}</p>
            <p class="text-[10px] text-later-gray">${formatDate(tx.date)} • ${catText}</p>
          </div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <span class="text-sm font-extrabold ${color}">${isIncome ? '+' : '-'} ${formatCurrency(Math.abs(tx.amount))}</span>
          <button class="btn-edit-tx text-slate-300 hover:text-later-purple p-1.5" data-id="${tx.id}" title="Editar"><i class="fa-solid fa-pen"></i></button>
          <button class="btn-delete-tx text-slate-300 hover:text-later-pink p-1.5" data-id="${tx.id}" title="Excluir"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      `;
      txHistoryList.appendChild(row);
    });
  });
}

// Histórico de abastecimentos (Transporte), agrupado por mês como um extrato bancário.
function renderFuelStatement() {
  const fuelList = document.getElementById('fuel-history-list');
  fuelList.innerHTML = '';
  if (appState.fuelLogs.length === 0) {
    fuelList.innerHTML = '<p class="text-xs text-later-gray text-center py-4">Nenhum abastecimento cadastrado.</p>';
    return;
  }

  groupByMonth(appState.fuelLogs).forEach(group => {
    const monthTotal = group.items.reduce((sum, log) => sum + log.spent, 0);

    const header = document.createElement('div');
    header.className = "flex items-center justify-between px-1 pt-3 first:pt-0";
    header.innerHTML = `
      <p class="text-xs font-extrabold text-later-navy uppercase tracking-wider">${group.label}</p>
      <p class="text-[10px] font-bold text-later-gray">${formatCurrency(monthTotal)}</p>
    `;
    fuelList.appendChild(header);

    group.items.forEach(log => {
      const typeText = log.type === 'energia' ? 'Elétrico (kW)' : log.type === 'gasolina' ? 'Gasolina' : 'Álcool';
      const indicatorText = log.odometer ? `${log.odometer} Km` : `${log.units.toFixed(1)} ${log.type === 'energia' ? 'kW' : 'L'}`;
      const rendimentoText = log.odometer ? `• Custo/Km: ${formatCurrency(log.spent / log.units)}` : `• Rendimento: ${(log.spent / log.units).toFixed(2)} R$/unid.`;

      const row = document.createElement('div');
      row.className = "bg-luxo-surface p-4 rounded-2xl border border-slate-100 flex justify-between items-center";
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
  });
}

function updateUI() {
  if (!appState.user) return;

  document.getElementById('header-user-name').innerText = `Olá, ${appState.user.name.split(' ')[0]}`;

  // "Receitas do Mês" / "Gastos do Mês" e a regra 50/30/20 usam só o mês corrente;
  // o "Saldo Atual Estimado" continua acumulado (todas as transações).
  const monthTotals = computeFinancialTotals(currentMonthRef());
  const allTotals = computeFinancialTotals();
  const { totalIncome, totalExpense, fixedExpense, variableExpense, dailyExpense, leisureExpense, investmentExpense } = monthTotals;

  const balance = allTotals.totalIncome - allTotals.totalExpense;

  document.getElementById('dash-balance').innerText = formatCurrency(balance);
  document.getElementById('dash-income').innerText = `+ ${formatCurrency(totalIncome)}`;
  document.getElementById('dash-expenses').innerText = `- ${formatCurrency(totalExpense)}`;

  // Na regra 50/30/20, "Variável" agrupa gastos variáveis, consumo diário e lazer.
  const variableGroup = variableExpense + dailyExpense + leisureExpense;
  const fixedPct = totalIncome > 0 ? (fixedExpense / totalIncome) * 100 : 0;
  const varPct = totalIncome > 0 ? (variableGroup / totalIncome) * 100 : 0;
  const invPct = totalIncome > 0 ? (investmentExpense / totalIncome) * 100 : 0;

  document.getElementById('rule-fixed-bar').style.width = `${Math.min(fixedPct, 100)}%`;
  document.getElementById('rule-var-bar').style.width = `${Math.min(varPct, 100)}%`;
  document.getElementById('rule-inv-bar').style.width = `${Math.min(invPct, 100)}%`;

  document.getElementById('rule-fixed-lbl').innerText = `${fixedPct.toFixed(0)}% (${formatCurrency(fixedExpense)})`;
  document.getElementById('rule-variable-lbl').innerText = `${varPct.toFixed(0)}% (${formatCurrency(variableGroup)})`;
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

  renderTransactionsStatement();

  const currentMonthFuelLogs = appState.fuelLogs.filter(log => monthKeyOf(log.date) === currentMonthRef());
  let fuelTotalSpent = 0;
  let totalUnits = 0;
  currentMonthFuelLogs.forEach(log => {
    fuelTotalSpent += log.spent;
    totalUnits += log.units;
  });

  document.getElementById('fuel-monthly-total').innerText = formatCurrency(fuelTotalSpent);
  const avgCost = totalUnits > 0 ? fuelTotalSpent / totalUnits : 0;
  document.getElementById('fuel-average-cost').innerText = `${formatCurrency(avgCost)}/${totalUnits > 0 && currentMonthFuelLogs[0]?.type === 'energia' ? 'kW' : 'L'}`;

  renderFuelStatement();

  document.getElementById('target-age-display').innerText = `${appState.onboardingData.retirementAge} anos`;
  document.getElementById('target-value-display').innerText = formatCurrency(appState.onboardingData.retirementIncome);

  const realInterestRate = 0.06;
  const neededPatrimony = (appState.onboardingData.retirementIncome * 12) / realInterestRate;
  document.getElementById('retirement-needed-patrimony').innerText = formatCurrency(neededPatrimony);

  runFutureSimulation();
  renderPortfolio();
  renderCreditCards();
  if (appState.economicIndices.updatedAt) {
    renderEconomicIndices();
  }
  if (appState.activeSubView === 'investments' && appState.activeInvestTab === 'simulator') {
    renderGoalTracking();
  }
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
  const ctxMonthly = document.getElementById('chart-monthly-summary').getContext('2d');

  const monthInput = document.getElementById('report-month');
  if (!monthInput.value) monthInput.value = currentMonthRef();
  const monthRef = monthInput.value;

  // Totais do mês selecionado (análise mensal) e acumulados (projeção)
  const monthTotals = computeFinancialTotals(monthRef);
  const allTotals = computeFinancialTotals();

  document.getElementById('report-month-label').innerText = `(${monthRefLabel(monthRef)})`;
  document.getElementById('report-month-income').innerText = formatCurrency(monthTotals.totalIncome);
  document.getElementById('report-month-expenses').innerText = formatCurrency(monthTotals.totalExpense);
  const monthBalance = monthTotals.totalIncome - monthTotals.totalExpense;
  const balanceEl = document.getElementById('report-month-balance');
  balanceEl.innerText = formatCurrency(monthBalance);
  balanceEl.className = `text-sm font-extrabold mt-0.5 ${monthBalance >= 0 ? 'text-later-teal' : 'text-later-pink'}`;

  if (chartIncomeExpenses) chartIncomeExpenses.destroy();
  if (chartSavingsEvolution) chartSavingsEvolution.destroy();
  if (chartMonthlySummary) chartMonthlySummary.destroy();

  // Somatório mensal: Receitas x Gastos dos últimos 12 meses
  const monthRefs = lastNMonthRefs(12);
  const monthlyIncomes = [];
  const monthlyExpenses = [];
  monthRefs.forEach(ref => {
    const t = computeFinancialTotals(ref);
    monthlyIncomes.push(t.totalIncome);
    monthlyExpenses.push(t.totalExpense);
  });

  chartMonthlySummary = new Chart(ctxMonthly, {
    type: 'bar',
    data: {
      labels: monthRefs.map(monthRefLabel),
      datasets: [
        { label: 'Receitas', data: monthlyIncomes, backgroundColor: '#00EDA4', borderRadius: 6 },
        { label: 'Gastos', data: monthlyExpenses, backgroundColor: '#F98C65', borderRadius: 6 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { font: { family: 'Inter', size: 11 } } }
      },
      scales: {
        x: { ticks: { font: { size: 9 } } },
        y: { ticks: { callback: value => 'R$ ' + value.toLocaleString('pt-BR') } }
      }
    }
  });

  // Distribuição do mês selecionado
  chartIncomeExpenses = new Chart(ctx1, {
    type: 'doughnut',
    data: {
      labels: ['Ganhos', 'Custo Fixo', 'Consumo Diário', 'Lazer', 'Gasto Variável', 'Investidos'],
      datasets: [{
        data: [
          monthTotals.totalIncome,
          monthTotals.fixedExpense,
          monthTotals.dailyExpense,
          monthTotals.leisureExpense,
          monthTotals.variableExpense,
          monthTotals.investmentExpense
        ],
        backgroundColor: ['#00EDA4', '#5D5CB0', '#25C6FE', '#FFB404', '#F98C65', '#93A2FF'],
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

  const years = [1, 3, 5, 10, 15, 20];
  const monthlyRate = 0.08 / 12;
  const monthlySave = Math.max(allTotals.investmentExpense, 300);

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

// --- METAS MENSAIS (ORÇAMENTO PLANEJADO x REALIZADO) ---
// O usuário define no início do mês quanto pretende destinar a cada área; o app compara
// com o realizado (transações do mês). Estourar meta de despesa é ruim; superar a meta
// de investimento é bom.
const BUDGET_CATEGORIES = [
  { key: 'fixos', label: 'Custos Fixos', icon: 'fa-house', color: '#5D5CB0', kind: 'expense' },
  { key: 'diario', label: 'Consumo Diário', icon: 'fa-cart-shopping', color: '#25C6FE', kind: 'expense' },
  { key: 'lazer', label: 'Lazer', icon: 'fa-umbrella-beach', color: '#F98C65', kind: 'expense' },
  { key: 'investimentos', label: 'Investimentos', icon: 'fa-piggy-bank', color: '#00EDA4', kind: 'investment' }
];

function getMonthBudget(monthRef) {
  return appState.monthlyBudgets.find(b => b.monthRef === monthRef) || null;
}

// Realizado do mês por categoria de meta. Gastos 'variavel' (categoria legada) contam
// junto com 'diario' como consumo do dia a dia.
function computeRealizedBudget(monthRef) {
  const t = computeFinancialTotals(monthRef);
  return {
    fixos: t.fixedExpense,
    diario: t.dailyExpense + t.variableExpense,
    lazer: t.leisureExpense,
    investimentos: t.investmentExpense
  };
}

function upsertLocalBudget(monthRef, values) {
  const existing = getMonthBudget(monthRef);
  if (existing) {
    Object.assign(existing, values);
  } else {
    appState.monthlyBudgets.push({
      id: Math.random().toString(36).substr(2, 9),
      monthRef,
      ...values
    });
    appState.monthlyBudgets.sort((a, b) => a.monthRef.localeCompare(b.monthRef));
  }
}

async function saveMonthlyBudget(e) {
  e.preventDefault();
  const monthInput = document.getElementById('budget-month');
  const monthRef = monthInput.value || currentMonthRef();
  const values = {
    fixos: parseFloat(document.getElementById('budget-fixos').value) || 0,
    diario: parseFloat(document.getElementById('budget-diario').value) || 0,
    lazer: parseFloat(document.getElementById('budget-lazer').value) || 0,
    investimentos: parseFloat(document.getElementById('budget-invest').value) || 0
  };

  if (supabaseClient && appState.user) {
    try {
      const { error } = await supabaseClient.from('monthly_budgets').upsert({
        user_id: appState.user.id,
        month_ref: monthRef,
        fixed_costs: values.fixos,
        daily_spending: values.diario,
        leisure: values.lazer,
        investments: values.investimentos
      }, { onConflict: 'user_id,month_ref' });
      if (error) throw error;
      await fetchUserDataFromSupabase();
    } catch (err) {
      // Tabela ainda não criada no Supabase (ou sem conexão): mantém a meta localmente
      // para o app continuar funcionando.
      console.warn('Meta salva apenas localmente:', err.message || err);
      upsertLocalBudget(monthRef, values);
    }
  } else {
    upsertLocalBudget(monthRef, values);
  }

  renderBudgetView();
  saveStateToStorage();
}

// Percentual realizado sobre o planejado (100 = exatamente na meta)
function budgetPct(planned, realized) {
  if (planned > 0) return (realized / planned) * 100;
  return realized > 0 ? 999 : 0;
}

function renderBudgetView() {
  const monthInput = document.getElementById('budget-month');
  if (!monthInput.value) monthInput.value = currentMonthRef();
  const monthRef = monthInput.value;

  const budget = getMonthBudget(monthRef);
  const realized = computeRealizedBudget(monthRef);
  const isCurrentMonth = monthRef === currentMonthRef();
  const monthEnded = monthRef < currentMonthRef();

  // Preenche o formulário com a meta existente (ou limpa)
  document.getElementById('budget-fixos').value = budget ? budget.fixos : '';
  document.getElementById('budget-diario').value = budget ? budget.diario : '';
  document.getElementById('budget-lazer').value = budget ? budget.lazer : '';
  document.getElementById('budget-invest').value = budget ? budget.investimentos : '';

  const statusEl = document.getElementById('budget-form-status');
  if (budget) {
    statusEl.innerText = 'Metas definidas';
    statusEl.className = 'text-[10px] bg-later-teal/10 text-emerald-600 px-2 py-0.5 rounded-full font-bold';
  } else {
    statusEl.innerText = 'Sem metas neste mês';
    statusEl.className = 'text-[10px] bg-later-yellow/10 text-amber-600 px-2 py-0.5 rounded-full font-bold';
  }

  const resultsEl = document.getElementById('budget-results');
  const insightsEl = document.getElementById('budget-insights');
  const chartCard = document.getElementById('budget-month-chart-card');
  resultsEl.innerHTML = '';
  insightsEl.innerHTML = '';

  if (!budget) {
    chartCard.classList.add('hidden');
    if (chartBudgetMonth) { chartBudgetMonth.destroy(); chartBudgetMonth = null; }
    resultsEl.innerHTML = `
      <div class="bg-luxo-surface p-5 rounded-3xl shadow-sm border border-slate-100 text-center">
        <p class="text-xs text-later-gray">Nenhuma meta cadastrada para <strong>${monthRefLabel(monthRef)}</strong>.
        Preencha os valores acima para começar a acompanhar Planejado x Realizado.</p>
      </div>`;
  } else {
    // Cards por categoria: Planejado x Realizado com barra de progresso e status
    BUDGET_CATEGORIES.forEach(cat => {
      const planned = budget[cat.key] || 0;
      const real = realized[cat.key] || 0;
      const pct = budgetPct(planned, real);
      const isExpense = cat.kind === 'expense';

      let badge, barColor;
      if (isExpense) {
        if (planned <= 0 && real <= 0) {
          badge = `<span class="text-[10px] bg-slate-100 text-later-gray px-2 py-0.5 rounded-full font-bold">Sem meta</span>`;
          barColor = '#DCE4EC';
        } else if (real > planned) {
          badge = `<span class="text-[10px] bg-red-50 text-red-600 px-2 py-0.5 rounded-full font-bold"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Estourou ${formatCurrency(real - planned)}</span>`;
          barColor = '#EF4444';
        } else if (pct >= 80) {
          badge = `<span class="text-[10px] bg-later-yellow/10 text-amber-600 px-2 py-0.5 rounded-full font-bold"><i class="fa-solid fa-gauge-high mr-1"></i>${pct.toFixed(0)}% usado</span>`;
          barColor = '#FFB404';
        } else {
          badge = `<span class="text-[10px] bg-later-teal/10 text-emerald-600 px-2 py-0.5 rounded-full font-bold"><i class="fa-solid fa-circle-check mr-1"></i>Dentro da meta</span>`;
          barColor = cat.color;
        }
      } else {
        if (real >= planned && planned > 0) {
          badge = `<span class="text-[10px] bg-later-teal/10 text-emerald-600 px-2 py-0.5 rounded-full font-bold"><i class="fa-solid fa-trophy mr-1"></i>Meta atingida!</span>`;
          barColor = '#00C88A';
        } else if (planned <= 0) {
          badge = `<span class="text-[10px] bg-slate-100 text-later-gray px-2 py-0.5 rounded-full font-bold">Sem meta</span>`;
          barColor = '#DCE4EC';
        } else {
          badge = `<span class="text-[10px] bg-later-yellow/10 text-amber-600 px-2 py-0.5 rounded-full font-bold">Faltam ${formatCurrency(planned - real)}</span>`;
          barColor = cat.color;
        }
      }

      const row = document.createElement('div');
      row.className = 'bg-luxo-surface p-4 rounded-2xl border border-slate-100 space-y-2';
      row.innerHTML = `
        <div class="flex justify-between items-center gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style="background:${cat.color}1A;color:${cat.color}"><i class="fa-solid ${cat.icon}"></i></span>
            <div class="min-w-0">
              <p class="text-sm font-bold text-later-navy truncate">${cat.label}</p>
              <p class="text-[10px] text-later-gray">Planejado: <strong>${formatCurrency(planned)}</strong> • Realizado: <strong>${formatCurrency(real)}</strong></p>
            </div>
          </div>
          ${badge}
        </div>
        <div class="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
          <div class="h-full rounded-full transition-all duration-500" style="width:${Math.min(pct, 100)}%;background:${barColor}"></div>
        </div>`;
      resultsEl.appendChild(row);
    });

    // Gráfico do mês: Planejado x Realizado por categoria
    chartCard.classList.remove('hidden');
    if (chartBudgetMonth) chartBudgetMonth.destroy();
    chartBudgetMonth = new Chart(document.getElementById('chart-budget-month').getContext('2d'), {
      type: 'bar',
      data: {
        labels: BUDGET_CATEGORIES.map(c => c.label),
        datasets: [
          { label: 'Planejado', data: BUDGET_CATEGORIES.map(c => budget[c.key] || 0), backgroundColor: '#93A2FF', borderRadius: 6 },
          { label: 'Realizado', data: BUDGET_CATEGORIES.map(c => realized[c.key] || 0), backgroundColor: '#5D5CB0', borderRadius: 6 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { font: { family: 'Inter', size: 11 } } }
        },
        scales: {
          x: { ticks: { font: { size: 9 } } },
          y: { ticks: { callback: value => 'R$ ' + value.toLocaleString('pt-BR') } }
        }
      }
    });

    renderBudgetInsights(budget, realized, { isCurrentMonth, monthEnded, monthRef });
  }

  renderBudgetAnnual(monthRef.slice(0, 4));
}

// Indicativos para melhorar os dados e o atingimento das metas
function renderBudgetInsights(budget, realized, ctx) {
  const insightsEl = document.getElementById('budget-insights');
  const insights = [];

  BUDGET_CATEGORIES.forEach(cat => {
    const planned = budget[cat.key] || 0;
    const real = realized[cat.key] || 0;
    if (cat.kind === 'expense') {
      if (planned > 0 && real > planned) {
        const overPct = ((real - planned) / planned) * 100;
        insights.push({
          tone: 'bad',
          icon: 'fa-triangle-exclamation',
          text: `Você estourou a meta de <strong>${cat.label}</strong> em ${formatCurrency(real - planned)} (${overPct.toFixed(0)}% acima do planejado). ${ctx.monthEnded ? 'Considere aumentar o valor planejado ou revisar esses gastos no próximo mês.' : 'Tente segurar esses gastos até o fim do mês.'}`
        });
      } else if (planned > 0 && budgetPct(planned, real) >= 80 && ctx.isCurrentMonth) {
        insights.push({
          tone: 'warn',
          icon: 'fa-gauge-high',
          text: `Atenção: você já usou <strong>${budgetPct(planned, real).toFixed(0)}%</strong> da meta de <strong>${cat.label}</strong> e o mês ainda não acabou.`
        });
      } else if (planned > 0 && ctx.monthEnded && real <= planned) {
        insights.push({
          tone: 'good',
          icon: 'fa-circle-check',
          text: `<strong>${cat.label}</strong> fechou dentro da meta: sobrou ${formatCurrency(planned - real)} do planejado. Que tal direcionar essa sobra para investimentos?`
        });
      }
    } else {
      if (planned > 0 && real >= planned) {
        insights.push({
          tone: 'good',
          icon: 'fa-trophy',
          text: `Parabéns! Você ${real > planned ? 'superou' : 'atingiu'} a meta de <strong>Investimentos</strong>${real > planned ? ` em ${formatCurrency(real - planned)}` : ''}. Ultrapassar essa meta é excelente para o seu futuro.`
        });
      } else if (planned > 0 && ctx.isCurrentMonth) {
        insights.push({
          tone: 'warn',
          icon: 'fa-piggy-bank',
          text: `Faltam ${formatCurrency(planned - real)} para a meta de <strong>Investimentos</strong> deste mês. Registre os aportes com a categoria "Investimentos / Reserva".`
        });
      } else if (planned > 0 && ctx.monthEnded && real < planned) {
        insights.push({
          tone: 'bad',
          icon: 'fa-piggy-bank',
          text: `A meta de <strong>Investimentos</strong> não foi atingida: faltaram ${formatCurrency(planned - real)}. Tente automatizar o aporte logo no início do mês.`
        });
      }
    }
  });

  // Visão geral do mês: total planejado x realizado de despesas
  const plannedExpenses = (budget.fixos || 0) + (budget.diario || 0) + (budget.lazer || 0);
  const realizedExpenses = (realized.fixos || 0) + (realized.diario || 0) + (realized.lazer || 0);
  if (plannedExpenses > 0) {
    if (realizedExpenses <= plannedExpenses) {
      insights.push({
        tone: 'good',
        icon: 'fa-chart-line',
        text: `No geral, seus gastos estão em <strong>${((realizedExpenses / plannedExpenses) * 100).toFixed(0)}%</strong> do total planejado (${formatCurrency(realizedExpenses)} de ${formatCurrency(plannedExpenses)}).`
      });
    } else {
      insights.push({
        tone: 'bad',
        icon: 'fa-chart-line',
        text: `No geral, seus gastos ultrapassaram o total planejado do mês em <strong>${formatCurrency(realizedExpenses - plannedExpenses)}</strong>.`
      });
    }
  }

  const toneStyles = {
    good: 'border-later-teal/30 bg-later-teal/5 text-emerald-700',
    warn: 'border-later-yellow/40 bg-later-yellow/5 text-amber-700',
    bad: 'border-red-200 bg-red-50 text-red-700'
  };

  insightsEl.innerHTML = insights.map(i => `
    <div class="p-4 rounded-2xl border ${toneStyles[i.tone]} flex items-start gap-3">
      <span class="pt-0.5"><i class="fa-solid ${i.icon}"></i></span>
      <p class="text-xs leading-relaxed">${i.text}</p>
    </div>`).join('');
}

// Consolidado do ano: soma de planejado x realizado por categoria e gráfico mês a mês,
// para uma visão de atingimento mais ampliada.
function renderBudgetAnnual(year) {
  document.getElementById('budget-annual-year').innerText = `(${year})`;
  const cardsEl = document.getElementById('budget-annual-cards');
  const emptyEl = document.getElementById('budget-annual-empty');
  const chartBox = document.getElementById('budget-annual-chart-box');

  const yearBudgets = appState.monthlyBudgets.filter(b => b.monthRef.startsWith(`${year}-`));

  if (yearBudgets.length === 0) {
    cardsEl.innerHTML = '';
    emptyEl.classList.remove('hidden');
    chartBox.classList.add('hidden');
    if (chartBudgetYear) { chartBudgetYear.destroy(); chartBudgetYear = null; }
    return;
  }

  emptyEl.classList.add('hidden');
  chartBox.classList.remove('hidden');

  // Totais anuais por categoria (realizado somado apenas nos meses que têm meta,
  // para a comparação planejado x realizado ser justa)
  cardsEl.innerHTML = BUDGET_CATEGORIES.map(cat => {
    let plannedSum = 0;
    let realizedSum = 0;
    yearBudgets.forEach(b => {
      plannedSum += b[cat.key] || 0;
      realizedSum += computeRealizedBudget(b.monthRef)[cat.key] || 0;
    });

    const isExpense = cat.kind === 'expense';
    const pct = budgetPct(plannedSum, realizedSum);
    const onTarget = isExpense ? realizedSum <= plannedSum : realizedSum >= plannedSum;
    const pctColor = plannedSum <= 0 ? 'text-later-gray' : onTarget ? 'text-emerald-600' : (isExpense ? 'text-red-600' : 'text-amber-600');

    return `
      <div class="p-3 rounded-2xl border border-slate-100 bg-slate-50/50">
        <div class="flex items-center gap-1.5">
          <span class="text-xs" style="color:${cat.color}"><i class="fa-solid ${cat.icon}"></i></span>
          <p class="text-[10px] font-bold text-later-navy uppercase tracking-wide">${cat.label}</p>
        </div>
        <p class="text-[10px] text-later-gray mt-1.5">Planejado: <strong>${formatCurrency(plannedSum)}</strong></p>
        <p class="text-[10px] text-later-gray">Realizado: <strong>${formatCurrency(realizedSum)}</strong></p>
        <p class="text-xs font-extrabold mt-1 ${pctColor}">${plannedSum > 0 ? `${pct.toFixed(0)}% da meta` : 'Sem meta'}</p>
      </div>`;
  }).join('');

  // Gráfico mês a mês do ano: gastos e investimentos, planejado x realizado
  const labels = MONTH_SHORT_NAMES;
  const plannedExp = new Array(12).fill(null);
  const realizedExp = new Array(12).fill(null);
  const plannedInv = new Array(12).fill(null);
  const realizedInv = new Array(12).fill(null);

  for (let m = 1; m <= 12; m++) {
    const ref = `${year}-${String(m).padStart(2, '0')}`;
    const b = getMonthBudget(ref);
    const r = computeRealizedBudget(ref);
    const hasRealized = r.fixos + r.diario + r.lazer + r.investimentos > 0;
    if (b) {
      plannedExp[m - 1] = (b.fixos || 0) + (b.diario || 0) + (b.lazer || 0);
      plannedInv[m - 1] = b.investimentos || 0;
    }
    if (b || hasRealized) {
      realizedExp[m - 1] = r.fixos + r.diario + r.lazer;
      realizedInv[m - 1] = r.investimentos;
    }
  }

  if (chartBudgetYear) chartBudgetYear.destroy();
  chartBudgetYear = new Chart(document.getElementById('chart-budget-year').getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'Gasto Planejado', data: plannedExp, backgroundColor: '#FBC5B1', borderRadius: 4 },
        { label: 'Gasto Realizado', data: realizedExp, backgroundColor: '#F98C65', borderRadius: 4 },
        { label: 'Invest. Planejado', data: plannedInv, backgroundColor: '#7FF5D1', borderRadius: 4 },
        { label: 'Invest. Realizado', data: realizedInv, backgroundColor: '#00C88A', borderRadius: 4 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { font: { family: 'Inter', size: 10 }, boxWidth: 12 } }
      },
      scales: {
        x: { ticks: { font: { size: 9 } } },
        y: { ticks: { callback: value => 'R$ ' + value.toLocaleString('pt-BR') } }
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
