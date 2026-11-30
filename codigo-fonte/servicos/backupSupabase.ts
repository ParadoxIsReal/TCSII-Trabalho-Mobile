import 'react-native-url-polyfill/auto';
import {createClient} from '@supabase/supabase-js';
import type {SupabaseClient} from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import {Platform} from 'react-native';

// Contrato do backup remoto: descreve os dados locais que podem ser enviados ou restaurados.
export type DadosBackupSupabase = {
  categoryPages: string[][];
  resources: {
    id: string;
    icon: string;
    name: string;
    quantity: string;
    category: string;
  }[];
  activities: {
    id: string;
    name: string;
    category: string;
    resources: {name: string; required: number}[];
    tempoConstrucaoSegundos: number;
    terminaConstrucaoEm?: number;
    idNotificacao?: string;
  }[];
};

// Adaptador que envia a sessão e o refresh token do SDK ao armazenamento seguro do dispositivo.
const armazenamentoSeguroSessao = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

// Mantém uma única instância do cliente durante a execução do aplicativo.
let clienteSupabase: SupabaseClient | null = null;

// Cria um único cliente somente quando a URL HTTPS e a chave pública foram configuradas.
export function obterClienteSupabase(): SupabaseClient | null {
  const urlProjeto = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');
  const chavePublicavel = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!urlProjeto || !chavePublicavel) {
    return null;
  }

  let urlProjetoValidada: URL;
  try {
    urlProjetoValidada = new URL(urlProjeto);
  } catch {
    throw new Error('EXPO_PUBLIC_SUPABASE_URL deve ser uma URL HTTPS válida.');
  }
  if (urlProjetoValidada.protocol !== 'https:' || !urlProjetoValidada.hostname) {
    throw new Error('EXPO_PUBLIC_SUPABASE_URL deve ser uma URL HTTPS válida.');
  }

  if (clienteSupabase === null) {
    clienteSupabase = createClient(urlProjeto, chavePublicavel, {
      auth: {
        storage: armazenamentoSeguroSessao,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    });
  }

  return clienteSupabase;
}

// Garante uma sessão autenticada anonimamente e envia os dados locais ao backup remoto.
export async function enviarDadosBackupAoSupabase(dados: DadosBackupSupabase): Promise<void> {
  if (Platform.OS === 'web') {
    throw new Error('O backup seguro está disponível no app Android ou iOS.');
  }

  const cliente = obterClienteSupabase();
  if (cliente === null) {
    throw new Error('Configure EXPO_PUBLIC_SUPABASE_URL e EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY no arquivo .env.');
  }

  const idUsuario = await obterIdUsuarioAutenticado(cliente);

  const {error} = await cliente.from('app_backups').upsert({
    user_id: idUsuario,
    data: dados,
    updated_at: new Date().toISOString(),
  }, {onConflict: 'user_id'});

  if (error) {
    throw error;
  }
}

// Busca o backup da sessão atual; nulo significa que nenhum registro remoto existe.
export async function restaurarDadosBackupDoSupabase(): Promise<DadosBackupSupabase | null> {
  if (Platform.OS === 'web') {
    throw new Error('A restauração segura está disponível no app Android ou iOS.');
  }

  const cliente = obterClienteSupabase();
  if (cliente === null) {
    throw new Error('Configure EXPO_PUBLIC_SUPABASE_URL e EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY no arquivo .env.');
  }

  const idUsuario = await obterIdUsuarioAutenticado(cliente);
  const {data: registro, error} = await cliente
    .from('app_backups')
    .select('data')
    .eq('user_id', idUsuario)
    .maybeSingle();

  if (error) {
    throw error;
  }
  if (registro === null) {
    return null;
  }
  if (!validarEstruturaBackupSupabase(registro.data)) {
    throw new Error('O backup encontrado tem um formato inválido.');
  }

  return registro.data;
}

// Reaproveita a sessão persistida ou cria uma sessão anônima na primeira operação.
async function obterIdUsuarioAutenticado(cliente: SupabaseClient): Promise<string> {
  const {data: dadosSessao, error: erroSessao} = await cliente.auth.getSession();
  if (erroSessao) {
    throw erroSessao;
  }

  const idUsuarioAtual = dadosSessao.session?.user.id;
  if (idUsuarioAtual) {
    return idUsuarioAtual;
  }

  const {data: dadosAnonimos, error: erroAnonimo} = await cliente.auth.signInAnonymously();
  if (erroAnonimo) {
    throw new Error(`Não foi possível iniciar a sessão anônima: ${erroAnonimo.message}`);
  }
  if (dadosAnonimos.user === null) {
    throw new Error('A autenticação anônima não retornou um usuário.');
  }

  return dadosAnonimos.user.id;
}

// Valida o JSON remoto antes de permitir que ele substitua o estado local.
function validarEstruturaBackupSupabase(valor: unknown): valor is DadosBackupSupabase {
  if (typeof valor !== 'object' || valor === null) {
    return false;
  }

  const dados = valor as Record<string, unknown>;
  return Array.isArray(dados.categoryPages)
    && dados.categoryPages.every((pagina) => Array.isArray(pagina) && pagina.every((categoria) => typeof categoria === 'string'))
    && Array.isArray(dados.resources)
    && dados.resources.every((recurso) => {
      if (typeof recurso !== 'object' || recurso === null) {
        return false;
      }
      const recursoValidado = recurso as Record<string, unknown>;
      return typeof recursoValidado.id === 'string'
        && typeof recursoValidado.icon === 'string'
        && typeof recursoValidado.name === 'string'
        && typeof recursoValidado.quantity === 'string'
        && typeof recursoValidado.category === 'string';
    })
    && Array.isArray(dados.activities)
    && dados.activities.every((atividade) => {
      if (typeof atividade !== 'object' || atividade === null) {
        return false;
      }
      const atividadeValidada = atividade as Record<string, unknown>;
      return typeof atividadeValidada.id === 'string'
        && typeof atividadeValidada.name === 'string'
        && typeof atividadeValidada.category === 'string'
        && typeof atividadeValidada.tempoConstrucaoSegundos === 'number'
        && Array.isArray(atividadeValidada.resources)
        && atividadeValidada.resources.every((recurso) => {
          if (typeof recurso !== 'object' || recurso === null) {
            return false;
          }
          const requisito = recurso as Record<string, unknown>;
          return typeof requisito.name === 'string' && typeof requisito.required === 'number';
        })
        && (atividadeValidada.terminaConstrucaoEm === undefined || typeof atividadeValidada.terminaConstrucaoEm === 'number')
        && (atividadeValidada.idNotificacao === undefined || typeof atividadeValidada.idNotificacao === 'string');
    });
}