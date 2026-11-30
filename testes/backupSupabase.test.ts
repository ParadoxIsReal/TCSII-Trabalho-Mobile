jest.mock('react-native-url-polyfill/auto', () => ({}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
}));
jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(),
}));

import * as ArmazenamentoSeguro from 'expo-secure-store';
import { createClient as criarClienteSupabase } from '@supabase/supabase-js';
import { Platform as Plataforma } from 'react-native';
import * as servicoBackup from '../codigo-fonte/servicos/backupSupabase';

const simularCriacaoCliente = jest.mocked(criarClienteSupabase);
const simularGravacaoOuAtualizacao = jest.fn();
const simularConsultaUnica = jest.fn();
const simularFiltroIgualdade = jest.fn(() => ({ maybeSingle: simularConsultaUnica }));
const simularSelecao = jest.fn(() => ({ eq: simularFiltroIgualdade }));
const clienteSimulado = {
  auth: {
    getSession: jest.fn(),
    signInAnonymously: jest.fn(),
  },
  from: jest.fn(() => ({
    upsert: simularGravacaoOuAtualizacao,
    select: simularSelecao,
  })),
};
const cargaUtilValida = {
  categoryPages: [['Fazenda']],
  resources: [{
    id: 'recurso-teste',
    icon: '*',
    name: 'Madeira',
    quantity: 'x3',
    category: 'Fazenda',
  }],
  activities: [{
    id: 'atividade-teste',
    name: 'Construir casa',
    category: 'Fazenda',
    resources: [{ name: 'Madeira', required: 2 }],
    tempoConstrucaoSegundos: 30,
  }],
};

beforeAll(() => {
  simularCriacaoCliente.mockReturnValue(clienteSimulado as unknown as ReturnType<typeof criarClienteSupabase>);
});

beforeEach(() => {
  Plataforma.OS = 'android';
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://farm-helper.supabase.co/';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'chave-publica-de-teste';
  clienteSimulado.auth.getSession.mockResolvedValue({
    data: { session: { user: { id: 'usuario-teste' } } },
    error: null,
  });
  clienteSimulado.auth.signInAnonymously.mockResolvedValue({
    data: { user: { id: 'usuario-anonimo-teste' } },
    error: null,
  });
  simularGravacaoOuAtualizacao.mockResolvedValue({ error: null });
  simularConsultaUnica.mockResolvedValue({ data: { data: cargaUtilValida }, error: null });
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  jest.clearAllMocks();
});

describe('cliente Supabase', () => {
  it('retorna null quando faltam configuração ou chave pública', () => {
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

    expect(servicoBackup.obterClienteSupabase()).toBeNull();

    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://farm-helper.supabase.co';
    expect(servicoBackup.obterClienteSupabase()).toBeNull();
  });

  it('rejeita uma URL HTTP antes de criar o cliente Supabase', () => {
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://farm-helper.supabase.co';

    expect(() => servicoBackup.obterClienteSupabase())
      .toThrow('EXPO_PUBLIC_SUPABASE_URL deve ser uma URL HTTPS válida.');
    expect(simularCriacaoCliente).not.toHaveBeenCalled();
  });

  it('cria uma instância com sessão persistida no SecureStore e a reutiliza', () => {
    expect(servicoBackup.obterClienteSupabase()).toBe(clienteSimulado);
    expect(servicoBackup.obterClienteSupabase()).toBe(clienteSimulado);
    expect(simularCriacaoCliente).toHaveBeenCalledTimes(1);
    const chamada = simularCriacaoCliente.mock.calls.at(-1);
    if (chamada === undefined) {
      throw new Error('O cliente Supabase não foi criado.');
    }
    const [url, chave, opcoes] = chamada;
    if (opcoes?.auth === undefined) {
      throw new Error('A configuração de autenticação não foi definida.');
    }
    expect(url).toBe('https://farm-helper.supabase.co');
    expect(chave).toBe('chave-publica-de-teste');
    expect(opcoes.auth).toEqual(expect.objectContaining({
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    }));
    expect(typeof opcoes.auth.storage?.getItem).toBe('function');
    expect(typeof opcoes.auth.storage?.setItem).toBe('function');
    expect(typeof opcoes.auth.storage?.removeItem).toBe('function');
    expect(ArmazenamentoSeguro.getItemAsync).toBeDefined();
  });
});

describe('envio e restauração segura de cópias de segurança', () => {
  it('envia os dados ao Supabase para o usuário autenticado', async () => {
    await servicoBackup.enviarDadosBackupAoSupabase(cargaUtilValida);

    expect(simularGravacaoOuAtualizacao).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: 'usuario-teste', data: cargaUtilValida }),
      { onConflict: 'user_id' },
    );
  });

  it('cria sessão anônima e propaga falhas de autenticação e gravação', async () => {
    clienteSimulado.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    simularGravacaoOuAtualizacao.mockResolvedValue({ error: new Error('falha ao gravar') });

    await expect(servicoBackup.enviarDadosBackupAoSupabase(cargaUtilValida)).rejects.toThrow('falha ao gravar');
    expect(clienteSimulado.auth.signInAnonymously).toHaveBeenCalledTimes(1);

    clienteSimulado.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    clienteSimulado.auth.signInAnonymously.mockResolvedValue({
      data: { user: null },
      error: new Error('falha na autenticação'),
    });
    await expect(servicoBackup.enviarDadosBackupAoSupabase(cargaUtilValida))
      .rejects.toThrow('Não foi possível iniciar a sessão anônima: falha na autenticação');

    clienteSimulado.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: new Error('falha ao recuperar a sessão'),
    });
    await expect(servicoBackup.enviarDadosBackupAoSupabase(cargaUtilValida))
      .rejects.toThrow('falha ao recuperar a sessão');
  });

  it('restaura dados válidos, retorna nulo sem registro e rejeita dados inválidos', async () => {
    await expect(servicoBackup.restaurarDadosBackupDoSupabase()).resolves.toEqual(cargaUtilValida);
    expect(simularSelecao).toHaveBeenCalledWith('data');
    expect(simularFiltroIgualdade).toHaveBeenCalledWith('user_id', 'usuario-teste');

    simularConsultaUnica.mockResolvedValueOnce({ data: null, error: null });
    await expect(servicoBackup.restaurarDadosBackupDoSupabase()).resolves.toBeNull();

    simularConsultaUnica.mockResolvedValueOnce({
      data: { data: { ...cargaUtilValida, resources: [{ id: 'campos-ausentes' }] } },
      error: null,
    });
    await expect(servicoBackup.restaurarDadosBackupDoSupabase())
      .rejects.toThrow('O backup encontrado tem um formato inválido.');

    simularConsultaUnica.mockResolvedValueOnce({ data: null, error: new Error('falha ao ler') });
    await expect(servicoBackup.restaurarDadosBackupDoSupabase()).rejects.toThrow('falha ao ler');
  });

  it.each([
    null,
    [],
    { ...cargaUtilValida, categoryPages: [['Fazenda', 1]] },
    { ...cargaUtilValida, resources: [null] },
    { ...cargaUtilValida, resources: [{ ...cargaUtilValida.resources[0], quantity: 3 }] },
    { ...cargaUtilValida, activities: [null] },
    { ...cargaUtilValida, activities: [{ ...cargaUtilValida.activities[0], resources: [null] }] },
    { ...cargaUtilValida, activities: [{ ...cargaUtilValida.activities[0], idNotificacao: 4 }] },
  ])('rejeita diferentes estruturas inválidas dos dados restaurados', async (dadosInvalidos) => {
    simularConsultaUnica.mockResolvedValue({
      data: { data: dadosInvalidos },
      error: null,
    });

    await expect(servicoBackup.restaurarDadosBackupDoSupabase())
      .rejects.toThrow('O backup encontrado tem um formato inválido.');
  });

  it('rejeita operações na web e quando o cliente não está configurado', async () => {
    Plataforma.OS = 'web';
    await expect(servicoBackup.enviarDadosBackupAoSupabase(cargaUtilValida))
      .rejects.toThrow('O backup seguro está disponível no app Android ou iOS.');
    await expect(servicoBackup.restaurarDadosBackupDoSupabase())
      .rejects.toThrow('A restauração segura está disponível no app Android ou iOS.');

    Plataforma.OS = 'android';
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    await expect(servicoBackup.enviarDadosBackupAoSupabase(cargaUtilValida))
      .rejects.toThrow('Configure EXPO_PUBLIC_SUPABASE_URL');
  });
});
