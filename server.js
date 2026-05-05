const express = require('express');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto'); // Nativo do Node para gerar IDs únicos
const Database = require('better-sqlite3');
const { GoogleGenerativeAI } = require("@google/generative-ai");
const cron = require('node-cron');
const multer = require('multer'); // IMPORTAÇÃO NOVA
const path = require('path');     // IMPORTAÇÃO NOVA
const fs = require('fs');



const genAI = new GoogleGenerativeAI('AIzaSyBoXfntd1DZHrmIHpXiYyZIiiWf4xw6oks'); 

const app = express();
app.use(cors());
app.use(express.json());
const PORT = 3333; // <-- Nova porta!
// Conectamos diretamente no arquivo do banco sem intermediários

const db = new Database('./igreja.db'); 

// 2. Configura o Multer para as Fotos (Isso resolve o erro da linha 369)
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);
app.use('/uploads', express.static(uploadDir));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});
const upload = multer({ storage });
// Permite acessar as fotos pelo navegador/app
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ==========================================
// AUTO-CRIAÇÃO DAS TABELAS DO BANCO DE DADOS
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS User (
    id TEXT PRIMARY KEY,
    name TEXT,
    email TEXT UNIQUE,
    password TEXT,
    church TEXT,
    funcao TEXT,
    batizado TEXT,
    telefone TEXT,
    bio TEXT,
    tipo_conta TEXT DEFAULT 'membro' /* <-- O CRACHÁ SECRETO */
  );

  CREATE TABLE IF NOT EXISTS estudos (
    id TEXT PRIMARY KEY,
    titulo TEXT,
    pastor_nome TEXT,
    video_url TEXT,
    conteudo_escrito TEXT,
    referencias TEXT,
    data_criacao DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS planos (
    id TEXT PRIMARY KEY,
    titulo TEXT,
    dias INTEGER,
    descricao TEXT,
    data_criacao DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS mapa_estudos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    titulo TEXT,
    descricao TEXT,
    referencias TEXT,
    categoria TEXT,
    ordem INTEGER
  );

  CREATE TABLE IF NOT EXISTS comunidades (
    id TEXT PRIMARY KEY,
    nome TEXT,
    descricao TEXT,
    foto_url TEXT DEFAULT null
  );

  CREATE TABLE IF NOT EXISTS mensagens (
    id TEXT PRIMARY KEY,
    comunidade_id TEXT,
    usuario TEXT,
    texto TEXT,
    imagem_url TEXT DEFAULT null,
    audio_url TEXT DEFAULT null,
    data DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS transacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tipo TEXT,
    titulo TEXT,
    valor REAL,
    data TEXT
  );
  CREATE TABLE IF NOT EXISTS versiculos_favoritos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_usuario TEXT,
    livro TEXT,
    capitulo INTEGER,
    versiculo INTEGER,
    texto TEXT,
    cor TEXT DEFAULT '#fef08a' /* Amarelo marca-texto padrão */
  );
   
  CREATE TABLE IF NOT EXISTS Eventos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    titulo TEXT,
    data TEXT,
    hora TEXT,
    local TEXT,
    descricao TEXT
  );

  CREATE TABLE IF NOT EXISTS Presencas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento_id INTEGER,
    usuario_email TEXT,
    usuario_nome TEXT,
    UNIQUE(evento_id, usuario_email) 
  );

  CREATE TABLE IF NOT EXISTS Avisos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    titulo TEXT,
    mensagem TEXT,
    data_postagem DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS devocionais (
    id TEXT PRIMARY KEY,
    titulo TEXT,
    versiculo TEXT,
    referencia TEXT,
    reflexao TEXT,
    aplicacao TEXT,
    oracao TEXT,
    autor TEXT,
    data_criacao DATETIME DEFAULT CURRENT_TIMESTAMP
  );
    
  CREATE TABLE IF NOT EXISTS financeiro (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    chave_pix TEXT,
    banco_nome TEXT
  );

`);
console.log('✅ Tabelas do banco de dados verificadas/criadas com sucesso!');


try {
  // 1. Transforma TODO MUNDO em membro comum primeiro
  db.prepare("UPDATE User SET tipo_conta = 'membro'").run();

  // 2. Promove APENAS o seu e-mail oficial para Administrador
  db.prepare("UPDATE User SET tipo_conta = 'admin' WHERE email = ?")
    .run('lr3988506@gmail.com'); 

  console.log("🛡️ Hierarquia de acesso atualizada com sucesso!");
} catch (e) {
  console.log("Erro ao atualizar hierarquia:", e);
}

try { 
  db.exec("ALTER TABLE comunidades ADD COLUMN foto_url TEXT;"); 
} catch (e) { 
  // Se a coluna já existir, ele apenas pula sem dar erro
}

try { db.exec("ALTER TABLE comunidades ADD COLUMN foto_url TEXT;"); } catch (e) {}
try { db.exec("ALTER TABLE mensagens ADD COLUMN imagem_url TEXT;"); } catch (e) {}
try { db.exec("ALTER TABLE mensagens ADD COLUMN audio_url TEXT;"); } catch (e) {}
db.exec(`INSERT OR IGNORE INTO financeiro (id, chave_pix, banco_nome) VALUES (1, 'financeiro@casadeadoracao.com.br', 'Banco do Brasil')`);

// 🛠️ Reset da tabela para garantir os nomes corretos
try {
  db.exec("DROP TABLE IF EXISTS Avisos_Lidos");
  db.exec(`
    CREATE TABLE Avisos_Lidos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      aviso_id INTEGER,
      user_email TEXT, /* Mudamos para 'user_email' para casar com o seu código */
      data_leitura DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log("✅ Tabela Avisos_Lidos reconstruída com sucesso!");
} catch (e) {
  console.log("Erro ao recriar tabela:", e);
}

async function gerarMapaIA(tema) {
  const model = genAI.getGenerativeModel({ model: "gemini-flash-latest" });

  const prompt = `Gere um mapa de estudos cristão sobre o tema: "${tema}". 
  Retorne um array JSON com 4 lições. Cada objeto deve ter:
  "titulo", "descricao", "referencias" (versículos chave).
  Estruture de forma pedagógica, da lição mais simples para a mais profunda.`;

  try {
    const result = await model.generateContent(prompt);
    const response = await result.response;
    const licoes = JSON.parse(response.text().replace(/```json|```/g, ""));

    // Salva automaticamente no banco de dados na ordem gerada
    licoes.forEach((licao, index) => {
      db.prepare(`
        INSERT INTO mapa_estudos (titulo, descricao, referencias, categoria, ordem)
        VALUES (?, ?, ?, ?, ?)
      `).run(licao.titulo, licao.descricao, licao.referencias, tema, index + 1);
    });

    return { success: true };
  } catch (error) {
    console.error("Erro ao gerar mapa:", error);
  }
}

async function gerarPlanoLeituraIA(tema, dias) {
  const model = genAI.getGenerativeModel({ model: "gemini-flash-latest" });

  const prompt = `Crie um plano de leitura bíblica de ${dias} dias sobre o tema "${tema}".
  Retorne um objeto JSON com:
  "titulo" (Ex: ${dias} Dias de [TEMA]),
  "descricao" (Um resumo do objetivo do plano),
  "dias" (Um texto formatado listando: Dia 1: [Passagem], Dia 2: [Passagem]...).`;

  try {
    const result = await model.generateContent(prompt);
    const response = await result.response;
    const plano = JSON.parse(response.text().replace(/```json|```/g, ""));

    db.prepare(`
      INSERT INTO planos (titulo, descricao, dias)
      VALUES (?, ?, ?)
    `).run(plano.titulo, plano.descricao, plano.dias);

    return { success: true };
  } catch (error) {
    console.error("Erro ao gerar plano:", error);
  }
}

const JWT_SECRET = 'segredo_super_seguro_da_casa_de_adoracao';

app.use(cors());
app.use(express.json());

// Rota de teste rápido para ver se o servidor acordou
app.get('/ping', (req, res) => {
  res.send('PONG! O Servidor está vivo e respirando!');
});

// ==========================================
// 1. AUTENTICAÇÃO E USUÁRIOS
// ==========================================

app.post('/users', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    
    // ... código de verificação de existência ...

    const hashedPassword = await bcrypt.hash(password, 10);
    const id = crypto.randomUUID();
    
    // Inserimos o 'membro' direto no banco como padrão
    db.prepare(`
      INSERT INTO User (id, name, email, password, church, tipo_conta) 
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, name, email, hashedPassword, 'Casa de Adoração', 'membro');
    
    res.status(201).json({ id, name, email, tipo_conta: 'membro' });
  } catch (error) {
    res.status(500).json({ error: 'Erro interno ao criar usuário.' });
  }
});

app.put('/users/role', (req, res) => {
  const { email, novoCargo } = req.body; // novoCargo deve ser 'admin' ou 'membro'
  
  try {
    const statement = db.prepare('UPDATE User SET tipo_conta = ? WHERE email = ?');
    const info = statement.run(novoCargo, email);

    if (info.changes > 0) {
      res.json({ success: true, message: `Cargo atualizado para ${novoCargo}` });
    } else {
      res.status(404).json({ error: 'Usuário não encontrado.' });
    }
  } catch (error) {
    res.status(500).json({ error: 'Erro ao atualizar cargo no banco.' });
  }
});

app.post('/login', async (req, res) => {
  console.log(`\n🕵️ Tentativa de login recebida para o email: ${req.body.email}`);
  
  try {
    const { email, password } = req.body;

    const user = db.prepare('SELECT * FROM User WHERE email = ?').get(email);
    if (!user) {
      console.log('❌ Erro: Este email não existe no banco de dados.');
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }

    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
      console.log('❌ Erro: A senha digitada está errada.');
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }

    const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '7d' });
    console.log(`✅ Login efetuado com sucesso para: ${user.name}`);
    
    res.json({ 
      token, 
      user: { 
        id: user.id, 
        name: user.name, 
        email: user.email,
        church: user.church, 
        funcao: user.funcao, 
        batizado: user.batizado,
        tipo_conta: user.tipo_conta,
        foto_perfil: user.foto_perfil
      } 
    });
  } catch (error) {
    console.error('🚨 ERRO FATAL NO LOGIN:', error); // ISSO VAI NOS DIZER O PROBLEMA REAL!
    res.status(500).json({ error: 'Erro ao fazer login.' });
  }
});

// ==========================================
// ROTAS DE COMUNIDADES (COM FOTO E ÁUDIO)
// ==========================================

/// Buscar todas as comunidades
app.get('/comunidades', (req, res) => {
  try {
    const grupos = db.prepare('SELECT * FROM comunidades').all();
    res.json(grupos);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar comunidades' });
  }
});

// Criar comunidade com Foto (Usa o campo 'foto_perfil' enviado pelo App)
app.post('/comunidades', upload.single('foto_perfil'), (req, res) => {
  const { nome, descricao } = req.body;
  const id = crypto.randomUUID(); // Gera o ID necessário
  const foto_url = req.file ? `http://localhost:3333/uploads/${req.file.filename}` : null;

  const stmt = db.prepare('INSERT INTO comunidades (id, nome, descricao, foto_url) VALUES (?, ?, ?, ?)');
  stmt.run(id, nome, descricao, foto_url);
  res.json({ success: true });
});

app.post('/comunidades/:id/mensagens', upload.single('midia'), (req, res) => {
  const { usuario, texto, tipo } = req.body;
  const comunidade_id = req.params.id; 
  const id = crypto.randomUUID(); 

  let imagem_url = req.file && tipo === 'imagem' ? `http://localhost:3333/uploads/${req.file.filename}` : null;
  let audio_url = req.file && tipo === 'audio' ? `http://localhost:3333/uploads/${req.file.filename}` : null;

  try {
    const stmt = db.prepare(`
      INSERT INTO mensagens (id, comunidade_id, usuario, texto, imagem_url, audio_url) 
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    // Executa a inserção garantindo que comunidade_id não seja nulo
    stmt.run(id, comunidade_id, usuario, texto || "", imagem_url, audio_url);
    
    console.log(`✅ Mensagem salva: ${texto} no grupo ${comunidade_id}`);
    res.json({ success: true });
  } catch (error) {
    console.error("❌ Erro ao salvar no SQLite:", error.message);
    res.status(500).json({ error: error.message });
  }
});

// Buscar membros (Baseado em quem já enviou mensagens)
app.get('/comunidades/:id/membros', (req, res) => {
  const { id } = req.params;
  try {
    const membros = db.prepare('SELECT DISTINCT usuario FROM mensagens WHERE comunidade_id = ?').all(id);
    res.json(membros);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar membros' });
  }
});

// --- ROTA FALTANTE: BUSCAR MENSAGENS (GET) ---
app.get('/comunidades/:id/mensagens', (req, res) => {
  const { id } = req.params;
  try {
    // Buscamos todas as mensagens que pertencem a este grupo específico
    const mensagens = db.prepare('SELECT * FROM mensagens WHERE comunidade_id = ? ORDER BY data ASC').all(id);
    
    // Retornamos a lista (mesmo que esteja vazia, retorna [])
    res.json(mensagens);
  } catch (error) {
    console.error("Erro ao carregar mensagens:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar mensagens" });
  }
});

// Buscar membros ativos do grupo (pessoas que já enviaram mensagens)


// ==========================================
// 3. AGENDA E EVENTOS
// ==========================================

// ==========================================
// ROTAS DE AGENDA E EVENTOS
// ==========================================

// ROTA PARA CRIAR EVENTO/CULTO
app.post('/eventos', (req, res) => {
  const { titulo, data, hora, local, descricao } = req.body;
  
  try {
    db.prepare(`
      INSERT INTO Eventos (titulo, data, hora, local, descricao) 
      VALUES (?, ?, ?, ?, ?)
    `).run(titulo, data, hora, local, descricao);
    
    res.json({ success: true, message: "Evento adicionado à agenda!" });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao salvar evento.' });
  }
});

// ROTA PARA BUSCAR A AGENDA (Para exibir no app)
app.get('/eventos', (req, res) => {
  try {
    // Busca os eventos ordenados pela data (do mais próximo pro mais distante)
    const eventos = db.prepare('SELECT * FROM Eventos ORDER BY data ASC').all();
    res.json(eventos);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar agenda.' });
  }
});

// ==========================================
// 2. ROTAS DE PRESENÇA (EU VOU / VER QUEM VAI)
// ==========================================

// Rota para confirmar ou cancelar presença (efeito "Interruptor")
app.post('/eventos/presenca', (req, res) => {
  const { evento_id, usuario_email, usuario_nome } = req.body;
  try {
    // Verifica se o usuário já marcou presença neste evento
    const existe = db.prepare('SELECT * FROM Presencas WHERE evento_id = ? AND usuario_email = ?').get(evento_id, usuario_email);

    if (existe) {
      // Se já marcou, significa que ele quer desmarcar (desistiu de ir)
      db.prepare('DELETE FROM Presencas WHERE evento_id = ? AND usuario_email = ?').run(evento_id, usuario_email);
      res.json({ success: true, status: 'removido', message: "Presença cancelada." });
    } else {
      // Se não marcou ainda, nós confirmamos a presença
      db.prepare('INSERT INTO Presencas (evento_id, usuario_email, usuario_nome) VALUES (?, ?, ?)').run(evento_id, usuario_email, usuario_nome);
      res.json({ success: true, status: 'confirmado', message: "Presença confirmada!" });
    }
  } catch (error) {
    res.status(500).json({ error: 'Erro ao processar presença.' });
  }
});

// Rota para listar quem vai ao evento
app.get('/eventos/:id/presencas', (req, res) => {
  try {
    const lista = db.prepare('SELECT usuario_nome FROM Presencas WHERE evento_id = ?').all(req.params.id);
    res.json(lista);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar lista de presenças.' });
  }
});

// ==========================================
// ROTAS PARA ESTUDOS
// ==========================================

// Buscar todos os estudos
app.get('/estudos', (req, res) => {
  try {
    const rows = db.prepare("SELECT * FROM estudos ORDER BY data_criacao DESC").all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Criar um novo estudo (Para o AdminScreen)
app.post('/estudos', (req, res) => {
  const { titulo, pastor_nome, video_url, conteudo_escrito, referencias } = req.body;
  const id = crypto.randomUUID();
  
  // Garantir que não cheguem nulos
  const tituloSeguro = titulo || "Estudo sem título";
  const pastorSeguro = pastor_nome || "Liderança";
  const videoSeguro = video_url || "";
  const conteudoSeguro = conteudo_escrito || "";
  const refSegura = referencias || "";

  try {
    const stmt = db.prepare(`
      INSERT INTO estudos (id, titulo, pastor_nome, video_url, conteudo_escrito, referencias) 
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(id, tituloSeguro, pastorSeguro, videoSeguro, conteudoSeguro, refSegura);
    
    console.log(`✅ Estudo em vídeo "${tituloSeguro}" salvo com sucesso!`);
    res.json({ success: true, id });
  } catch (err) {
    console.error("❌ Erro ao salvar estudo:", err.message);
    res.status(500).json({ error: err.message });
  }
});
// ==========================================
// ROTAS PARA PLANOS DE LEITURA
// ==========================================

// Buscar todos os planos
app.get('/planos', (req, res) => {
  try {
    const rows = db.prepare("SELECT * FROM planos ORDER BY id DESC").all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Criar um novo plano
app.post('/planos', (req, res) => {
  const { titulo, dias, descricao } = req.body;
  
  // O UUID gera um TEXT. A tabela agora suportará TEXT.
  const id = crypto.randomUUID(); 

  // Se o usuário não digitar os dias, salva como 0 para não quebrar o banco (que exige INTEGER)
  const numeroDias = parseInt(dias) || 0; 
  
  // Garante que não chegue undefined no banco
  const tituloSeguro = titulo || "Plano sem título";
  const descSegura = descricao || "";

  try {
    const stmt = db.prepare('INSERT INTO planos (id, titulo, dias, descricao) VALUES (?, ?, ?, ?)');
    stmt.run(id, tituloSeguro, numeroDias, descSegura);
    
    console.log(`✅ Plano "${tituloSeguro}" salvo com sucesso!`);
    res.json({ success: true });
  } catch (error) {
    console.error("❌ Erro no SQLite ao salvar plano:", error.message);
    res.status(500).json({ error: error.message });
  }
});


// ==========================================
// ROTAS PARA MAPA DE ESTUDOS
// ==========================================

// Buscar todas as lições do mapa
app.get('/mapa-estudos', (req, res) => {
  try {
    const rows = db.prepare("SELECT * FROM mapa_estudos ORDER BY ordem ASC").all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Criar uma nova lição no mapa
app.post('/mapa-estudos', (req, res) => {
  const { titulo, descricao, referencias, categoria, ordem } = req.body;
  try {
    const info = db.prepare(`INSERT INTO mapa_estudos (titulo, descricao, referencias, categoria, ordem) VALUES (?, ?, ?, ?, ?)`).run(titulo, descricao, referencias, categoria, ordem);
    res.json({ id: info.lastInsertRowid, titulo, ordem });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ROTAS PARA O MURAL DE AVISOS
// ==========================================


// 2. Buscar avisos para mostrar na Home
app.get('/avisos', (req, res) => {
  const { email } = req.query; // Recebe o email do usuário logado

  try {
    // Esta query busca avisos que NÃO estão na tabela de lidos para este usuário
    const query = `
      SELECT * FROM Avisos 
      WHERE id NOT IN (
        SELECT aviso_id FROM Avisos_Lidos WHERE user_email = ?
      )
      ORDER BY id DESC
    `;
    
    const avisos = db.prepare(query).all(email);
    res.json(avisos);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar avisos filtrados.' });
  }
});
// Rota para marcar aviso como lido
app.post('/avisos/ler', (req, res) => {
  const { aviso_id, user_email } = req.body;
  console.log("Recebido para leitura:", aviso_id, user_email);
  
  try {
    db.prepare('INSERT INTO Avisos_Lidos (aviso_id, user_email) VALUES (?, ?)')
      .run(aviso_id, user_email);
    res.json({ success: true });
  } catch (error) {
    console.error("Erro no Banco:", error.message);
    res.status(500).json({ error: error.message });
  }
});
// 3. Apagar um aviso (Admin)
app.delete('/avisos/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM Avisos WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao apagar aviso.' });
  }
});

// Buscar avisos ativos (que não estão vencidos e o usuário ainda não leu)


// ==========================================
// ROTAS PARA PEDIDOS DE ORAÇÃO
// ==========================================

let pedidosMemoria = [
  { id: '1', usuario: 'Maria', pedido: 'Pela cirurgia do meu pai na próxima terça-feira.', privado: false, oracoes: 12, data: '2026-04-28' },
  { id: '2', usuario: 'João', pedido: 'Por uma porta de emprego na minha área.', privado: false, oracoes: 5, data: '2026-04-29' }
];

// Buscar pedidos públicos da comunidade
app.get('/pedidos-oracao', (req, res) => {
  // Retorna apenas os que NÃO são privados
  const publicos = pedidosMemoria.filter(p => p.privado === false);
  res.json(publicos);
});

// Criar um novo pedido
app.post('/pedidos-oracao', (req, res) => {
  const { usuario, pedido, privado } = req.body;
  const novoPedido = {
    id: Math.random().toString(),
    usuario,
    pedido,
    privado,
    oracoes: 0,
    data: new Date().toISOString().split('T')[0]
  };
  pedidosMemoria.unshift(novoPedido); // Adiciona no começo da lista
  res.json(novoPedido);
});

// Registrar que alguém está orando (Aumenta o contador)
app.put('/pedidos-oracao/:id/orando', (req, res) => {
  const { id } = req.params;
  const pedido = pedidosMemoria.find(p => p.id === id);
  if (pedido) {
    pedido.oracoes += 1;
    res.json({ success: true, oracoes: pedido.oracoes });
  } else {
    res.status(404).json({ error: 'Pedido não encontrado' });
  }
});

// ==========================================
// ROTAS FINANCEIRAS (LIDERANÇA)
// ==========================================

// ==========================================
// ROTAS DO FINANCEIRO (CAIXA DA IGREJA)
// ==========================================

// 1. Buscar transações e calcular saldos
app.get('/transacoes', (req, res) => {
  try {
    const transacoes = db.prepare('SELECT * FROM transacoes ORDER BY id DESC').all();
    
    let saldo = 0;
    let entradas = 0;
    let saidas = 0;

    // A mágica da matemática acontece aqui!
    transacoes.forEach(t => {
      if (t.tipo === 'entrada') {
        entradas += t.valor;
        saldo += t.valor;
      } else {
        saidas += t.valor;
        saldo -= t.valor;
      }
    });

    res.json({ transacoes, saldo, entradas, saidas });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar financeiro' });
  }
});

// 2. Registrar nova entrada ou saída
app.post('/transacoes', (req, res) => {
  const { tipo, titulo, valor } = req.body;
  
  // Pega a data de hoje formatada (Ex: 30 Abr 2026)
  const dataAtual = new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });

  try {
    db.prepare('INSERT INTO transacoes (tipo, titulo, valor, data) VALUES (?, ?, ?, ?)').run(tipo, titulo, valor, dataAtual);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao salvar transação' });
  }
});

// ==========================================
// ROTA PARA ATUALIZAR PERFIL COMPLETO
// ==========================================
app.put('/users/:id', (req, res) => {
  const { id } = req.params;
  const { name, church, funcao, batizado } = req.body; // <-- Puxando os dados novos
  
  try {
    // Atualizando todas as colunas no banco
    db.prepare('UPDATE User SET name = ?, church = ?, funcao = ?, batizado = ? WHERE id = ?')
      .run(name, church, funcao, batizado, id);
    
    console.log(`✅ Perfil atualizado: ${name}`);
    res.json({ success: true, name, church, funcao, batizado });
  } catch (error) {
    console.error("❌ Erro ao atualizar perfil:", error);
    res.status(500).json({ error: 'Erro ao atualizar dados no banco.' });
  }
});

// ==========================================
// ROTAS DE GESTÃO DE MEMBROS (ADMIN)
// ==========================================

// 1. Buscar todos os usuários da igreja
app.get('/users', (req, res) => {
  try {
    // Busca todo mundo, mas não traz a senha por segurança!
    const users = db.prepare('SELECT id, name, email, church, funcao, tipo_conta FROM User').all();
    res.json(users);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar usuários' });
  }
});

app.put('/users/foto', (req, res) => {
  const { email, fotoBase64 } = req.body;
  try {
    db.prepare('UPDATE User SET foto_perfil = ? WHERE email = ?').run(fotoBase64, email);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao salvar foto.' });
  }
});

// 2. Mudar o cargo do usuário (Membro <-> Admin)
app.put('/users/:id/cargo', (req, res) => {
  const { id } = req.params;
  const { tipo_conta } = req.body;
  
  try {
    db.prepare('UPDATE User SET tipo_conta = ? WHERE id = ?').run(tipo_conta, id);
    res.json({ success: true, tipo_conta });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao atualizar cargo' });
  }
});

// ==========================================
// ROTAS PARA APAGAR CONTEÚDO (ADMIN)
// ==========================================

// Apagar Estudo Bíblico
app.delete('/estudos/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM estudos WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: 'Estudo apagado com sucesso!' });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao apagar estudo no banco de dados.' });
  }
});

// Apagar Plano de Leitura
app.delete('/planos/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM planos WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: 'Plano apagado com sucesso!' });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao apagar plano no banco de dados.' });
  }
});

// Apagar Lição do Mapa de Estudos
app.delete('/mapa-estudos/:id', (req, res) => {
  try {
    // ⚠️ Atenção: Verifique se o nome da sua tabela é "mapa_estudos" mesmo
    db.prepare('DELETE FROM mapa_estudos WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: 'Lição apagada com sucesso!' });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao apagar lição no banco de dados.' });
  }
});

// ==========================================
// ROTAS DE VERSÍCULOS FAVORITOS
// ==========================================

// 1. Buscar os favoritos do usuário logado
app.get('/favoritos/:email', (req, res) => {
  try {
    const favoritos = db.prepare('SELECT * FROM versiculos_favoritos WHERE email_usuario = ?').all(req.params.email);
    res.json(favoritos);
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar favoritos.' });
  }
});

// 2. Salvar um versículo como favorito
app.post('/favoritos', (req, res) => {
  const { email_usuario, livro, capitulo, versiculo, texto, cor } = req.body;
  try {
    db.prepare(`
      INSERT INTO versiculos_favoritos (email_usuario, livro, capitulo, versiculo, texto, cor) 
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(email_usuario, livro, capitulo, versiculo, texto, cor || '#fef08a');
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao salvar favorito.' });
  }
});

// 3. Remover um favorito (Descurtir)
app.delete('/favoritos/:email/:livro/:capitulo/:versiculo', (req, res) => {
  const { email, livro, capitulo, versiculo } = req.params;
  try {
    db.prepare(`
      DELETE FROM versiculos_favoritos 
      WHERE email_usuario = ? AND livro = ? AND capitulo = ? AND versiculo = ?
    `).run(email, livro, capitulo, versiculo);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao remover favorito.' });
  }
});

// ==========================================
// ROTAS DE COMUNICADOS (AVISOS)
// ==========================================

// 1. Postar novo aviso (Admin)
app.post('/avisos', (req, res) => {
  const { titulo, mensagem } = req.body;
  try {
    db.prepare('INSERT INTO Avisos (titulo, mensagem) VALUES (?, ?)').run(titulo, mensagem);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Erro ao postar aviso.' });
  }
});

// ==========================================
// ROTAS DE GERAÇÃO POR INTELIGÊNCIA ARTIFICIAL (GEMINI)
// ==========================================
// Rota para buscar o devocional de hoje
app.get('/devocional/hoje', (req, res) => {
  try {
    // Usamos .get() no better-sqlite3 quando queremos apenas 1 resultado
    const devocional = db.prepare("SELECT * FROM devocionais ORDER BY data_criacao DESC LIMIT 1").get();
    
    if (!devocional) {
      // Se o banco estiver vazio, enviamos um JSON vazio ou mensagem de aviso para não quebrar o app
      return res.json({ 
        titulo: "Bem-vindo", 
        reflexao: "Aguardando a liderança postar o primeiro devocional." 
      });
    }
    
    res.json(devocional);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Rota POST para o Admin salvar o devocional
app.post('/devocionais-comunidade', (req, res) => {
  // Agora desestruturamos o 'usuario' que você mandou do Frontend
  const { usuario, titulo, versiculo, referencia, reflexao, aplicacao, oracao } = req.body;
  const id = crypto.randomUUID();

  const t = titulo || "Sem título";
  const v = versiculo || "";
  const ref = referencia || "";
  const refl = reflexao || "";
  const app_pratica = aplicacao || "";
  const orc = oracao || "";
  const autorSeguro = usuario || "Liderança"; // Fallback caso não venha o nome

  try {
    const stmt = db.prepare(`
      INSERT INTO devocionais (id, titulo, versiculo, referencia, reflexao, aplicacao, oracao, autor) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    // Adicionamos o 'autorSeguro' no final do .run()
    stmt.run(id, t, v, ref, refl, app_pratica, orc, autorSeguro);
    
    console.log(`✅ Devocional "${t}" publicado por ${autorSeguro}!`);
    res.json({ success: true });
  } catch (err) {
    console.error("❌ Erro ao postar devocional:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// 2. Gerar Plano de Leitura
app.post('/gerar-plano', async (req, res) => {
  const { tema, dias } = req.body;
  try {
    const model = genAI.getGenerativeModel({ model: "gemini-flash-latest" });
    const prompt = `Crie um plano de leitura bíblica de ${dias} dias sobre "${tema}".
    Retorne EXCLUSIVAMENTE JSON com: "titulo", "descricao" e "dias" (texto formatado: Dia 1 - [Passagem], Dia 2 - [Passagem]).`;
    
    const result = await model.generateContent(prompt);
    const plano = JSON.parse(await result.response.text().replace(/```json|```/g, ""));
    
    db.prepare('INSERT INTO planos (titulo, descricao, dias) VALUES (?, ?, ?)')
      .run(plano.titulo, plano.descricao, plano.dias);
      
    res.json({ success: true, message: "Plano criado!" });
  } catch (error) {
    res.status(500).json({ error: 'Falha na IA' });
  }
});

// 3. Gerar Mapa de Estudos (Trilha)
app.post('/gerar-mapa', async (req, res) => {
  const { tema } = req.body;
  try {
    const model = genAI.getGenerativeModel({ model: "gemini-flash-latest" });
    const prompt = `Crie uma trilha de estudos de 3 lições sobre "${tema}". 
    Retorne EXCLUSIVAMENTE um Array JSON contendo objetos com: "titulo", "descricao" e "referencias".`;
    
    const result = await model.generateContent(prompt);
    const licoes = JSON.parse(await result.response.text().replace(/```json|```/g, ""));
    
    licoes.forEach((licao, index) => {
      db.prepare('INSERT INTO mapa_estudos (titulo, descricao, referencias, categoria, ordem) VALUES (?, ?, ?, ?, ?)')
        .run(licao.titulo, licao.descricao, licao.referencias, tema, index + 1);
    });
    
    res.json({ success: true, message: "Trilha salva no Mapa!" });
  } catch (error) {
    res.status(500).json({ error: 'Falha na IA' });
  }
});

app.post('/gerar-estudo', async (req, res) => {
  const { tema } = req.body;

  if (!tema) {
    return res.status(400).json({ error: "O tema é obrigatório" });
  }

  try {
    const model = genAI.getGenerativeModel({ model: "gemini-flash-latest" });
    const prompt = `Gere um estudo bíblico profundo sobre o tema: ${tema}. 
                    Inclua referências bíblicas e uma aplicação prática.`;

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const textoEstudo = response.text();

    res.json({ estudo: textoEstudo });
  } catch (error) {
    console.error("Erro ao gerar estudo com IA:", error);
    res.status(500).json({ error: "Falha ao gerar o estudo. Tente novamente mais tarde." });
  }
});

app.get('/financeiro', (req, res) => {
  try {
    const info = db.prepare("SELECT * FROM financeiro WHERE id = 1").get();
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Atualizar a chave (Ação do Admin)
app.put('/financeiro', (req, res) => {
  const { chave_pix, banco_nome } = req.body;
  try {
    db.prepare("UPDATE financeiro SET chave_pix = ?, banco_nome = ? WHERE id = 1").run(chave_pix, banco_nome);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// INICIANDO O SERVIDOR
// ==========================================
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Banco de dados conectado via better-sqlite3!`);
  console.log(`🚀 Backend da Casa de Adoração blindado e rodando em 0.0.0.0:${PORT}`);
  console.log(`⏳ Pressione Ctrl + C para parar o servidor.`);
});

// Trava forçada: impede que o ambiente Linux esvazie o processo e feche o app
setInterval(() => {
    // Isso roda em silêncio a cada 1 hora apenas para manter o servidor vivo
}, 1000 * 60 * 60);

// Captura qualquer sinal de encerramento do sistema e avisa no terminal
process.on('SIGINT', () => {
  console.log('\n🛑 Servidor encerrado manualmente.');
  process.exit();
});