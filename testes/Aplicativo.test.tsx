import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent as acionarEvento, render as renderizar, screen as tela, waitFor as aguardar } from '@testing-library/react-native';
import React from 'react';
import { Alert as Alerta } from 'react-native';
import { cancelScheduledNotificationAsync as cancelarNotificacaoAgendada } from 'expo-notifications/build/cancelScheduledNotificationAsync';
import { scheduleNotificationAsync as agendarNotificacao } from 'expo-notifications/build/scheduleNotificationAsync';
import Aplicativo from '../Aplicativo';
import {
  enviarDadosBackupAoSupabase as enviarBackupAoSupabase,
  restaurarDadosBackupDoSupabase as restaurarBackupDoSupabase,
} from '../codigo-fonte/servicos/backupSupabase';

jest.mock('@react-native-async-storage/async-storage', () => (
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
));

jest.mock('../codigo-fonte/servicos/backupSupabase', () => ({
  enviarDadosBackupAoSupabase: jest.fn(),
  obterClienteSupabase: jest.fn(() => null),
  restaurarDadosBackupDoSupabase: jest.fn(),
}));

jest.mock('@react-navigation/native', () => {
  const BibliotecaReact = require('react');
  const ContextoNavegacao = BibliotecaReact.createContext({});

  return {
    __testNavigationContext: ContextoNavegacao,
    createNavigationContainerRef: () => ({ navigate: jest.fn() }),
    NavigationContainer: ({ children: filhos, onReady: aoFicarPronto }: { children: React.ReactNode; onReady?: () => void }) => {
      BibliotecaReact.useEffect(() => aoFicarPronto?.(), [aoFicarPronto]);
      return filhos;
    },
  };
});

jest.mock('@react-navigation/native-stack', () => {
  const BibliotecaReact = require('react');
  const ContextoNavegacao = require('@react-navigation/native').__testNavigationContext;

  function NavegadorTeste({ initialRouteName: nomeRotaInicial, children: filhos }: { initialRouteName: string; children: React.ReactNode }) {
    const [rota, definirRota] = BibliotecaReact.useState({ name: nomeRotaInicial, params: undefined });
    const telas = BibliotecaReact.Children.toArray(filhos) as {
      props: { name: string; children: (props: { navigation: unknown; route: { params: unknown } }) => React.ReactNode };
    }[];
    const telaAtiva = telas.find((item) => item.props.name === rota.name);
    const navegacao = {
      navigate: (name: string, params?: unknown) => definirRota({ name, params }),
      goBack: () => definirRota({ name: 'home', params: undefined }),
      reset: (state: { routes: { name: string }[] }) => definirRota({ name: state.routes[0].name, params: undefined }),
      setParams: (params: unknown) => definirRota((atual: { name: string; params: unknown }) => ({ ...atual, params })),
    };

    return BibliotecaReact.createElement(
      ContextoNavegacao.Provider,
      { value: navegacao },
      telaAtiva?.props.children({ navigation: navegacao, route: rota }),
    );
  }

  return {
    createNativeStackNavigator: () => ({
      Navigator: NavegadorTeste,
      Screen: () => null,
    }),
  };
});

jest.mock('react-native-safe-area-context', () => {
  const BibliotecaReact = require('react');
  const { View: Visualizacao } = require('react-native');

  return {
    SafeAreaProvider: ({ children: filhos }: { children: React.ReactNode }) => filhos,
    SafeAreaView: ({ children: filhos, ...propriedades }: { children: React.ReactNode }) => (
      BibliotecaReact.createElement(Visualizacao, propriedades, filhos)
    ),
  };
});

jest.mock('expo-notifications/build/NotificationsEmitter', () => ({
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  clearLastNotificationResponseAsync: jest.fn(),
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
}));

jest.mock('expo-notifications/build/NotificationPermissions', () => ({
  getPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
}));

jest.mock('expo-notifications/build/NotificationsHandler', () => ({
  setNotificationHandler: jest.fn(),
}));

jest.mock('expo-notifications/build/scheduleNotificationAsync', () => ({
  scheduleNotificationAsync: jest.fn().mockResolvedValue('notification-1'),
}));

jest.mock('expo-notifications/build/cancelScheduledNotificationAsync', () => ({
  cancelScheduledNotificationAsync: jest.fn().mockResolvedValue(undefined),
}));

const simularEnvioBackup = jest.mocked(enviarBackupAoSupabase);
const simularRestauracaoBackup = jest.mocked(restaurarBackupDoSupabase);
const simularAgendamentoNotificacao = jest.mocked(agendarNotificacao);
const simularCancelamentoNotificacao = jest.mocked(cancelarNotificacaoAgendada);

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  simularEnvioBackup.mockResolvedValue(undefined);
  simularRestauracaoBackup.mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('navegação e telas principais', () => {
  it('exibe a página inicial, abre tutoriais e retorna à página inicial', async () => {
    renderizar(<Aplicativo />);

    expect(await tela.findByText(/Farm/)).toBeTruthy();
    acionarEvento.press(tela.getByText('Ver tutoriais'));

    expect(await tela.findByText('Do estoque ao fim')).toBeTruthy();
    acionarEvento.press(tela.getByText('< Voltar'));
    expect(await tela.findByText('O que voce quer fazer?')).toBeTruthy();
  });

  it('carrega e migra dados persistidos no formato anterior', async () => {
    await AsyncStorage.setItem('farm-helper-app-data', JSON.stringify({
      categoryPages: [['Fazenda']],
      resources: [],
      activities: [{
        activityId: 'atividade-antiga',
        name: 'Construir silo',
        category: 'Fazenda',
        resources: [{ name: 'Madeira', required: 2 }],
        constructionTimeSeconds: 30,
        constructionEndsAt: 123456,
        notificationId: 'notificacao-antiga',
      }],
    }));

    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Atividades'));

    expect(await tela.findByText('Construir silo')).toBeTruthy();
    expect(tela.getByText('PRONTA')).toBeTruthy();
  });
});

describe('categorias e recursos', () => {
  it('cria categoria e recurso e persiste as alterações', async () => {
    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Categorias e recursos'));
    acionarEvento.press(tela.getByLabelText('Adicionar categoria ou recurso'));

    acionarEvento.changeText(tela.getByLabelText('Nome da categoria, obrigatório'), '  Mina  ');
    acionarEvento.press(tela.getByText('Salvar'));
    expect(await tela.findByText('Mina')).toBeTruthy();

    acionarEvento.press(tela.getByLabelText('Adicionar categoria ou recurso'));
    acionarEvento.press(tela.getByRole('tab', { name: 'Recurso' }));
    acionarEvento.changeText(tela.getByLabelText('Nome do recurso, obrigatório'), 'Ouro');
    acionarEvento.changeText(tela.getByLabelText('Quantidade do recurso, obrigatório'), '7');
    acionarEvento.press(tela.getByText('Salvar'));

    expect(await tela.findByText('Ouro')).toBeTruthy();
    await aguardar(async () => {
      const dadosSalvos = await AsyncStorage.getItem('farm-helper-app-data');
      expect(dadosSalvos).toContain('"name":"Ouro"');
      expect(dadosSalvos).toContain('"category":"Fazenda"');
    });
  });

  it('permite editar recurso e limpar a lista com confirmação', async () => {
    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Categorias e recursos'));
    acionarEvento.press(tela.getAllByLabelText('Editar Madeira')[0]);
    acionarEvento.changeText(tela.getByLabelText('Nome do recurso, obrigatório'), 'Madeira tratada');
    acionarEvento.press(tela.getByText('Salvar'));

    expect(await tela.findByText('Madeira tratada')).toBeTruthy();

    acionarEvento.press(tela.getAllByText('Limpar')[0]);
    expect(await tela.findByText('Limpar lista de recursos?')).toBeTruthy();
    acionarEvento.press(tela.getAllByText('Limpar')[1]);
    await aguardar(() => {
      expect(tela.getByText('Nenhum recurso cadastrado.')).toBeTruthy();
    });
  });

  it('renomeia categoria e remove a categoria e seus recursos associados', async () => {
    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Categorias e recursos'));
    acionarEvento.press(tela.getAllByText('Fazenda')[0]);
    acionarEvento.press(tela.getByText('Editar'));
    acionarEvento.changeText(tela.getByLabelText('Nome da categoria, obrigatório'), 'Fazenda nova');
    acionarEvento.press(tela.getByText('Salvar'));

    expect(await tela.findByText('Fazenda nova')).toBeTruthy();
    expect(tela.getByText('Madeira')).toBeTruthy();

    acionarEvento.press(tela.getAllByText('Aventura')[0]);
    acionarEvento.press(tela.getByLabelText('Excluir categoria selecionada'));
    await aguardar(() => {
      expect(tela.queryByText('Cristal')).toBeNull();
    });
  });
});

describe('atividades', () => {
  it('confirma exclusões por toque longo e pelos detalhes', async () => {
    const simulacaoAlerta = jest.spyOn(Alerta, 'alert').mockImplementation((_titulo, _mensagem, botoes) => {
      botoes?.find((botao) => botao.text === 'Excluir')?.onPress?.();
    });
    await AsyncStorage.setItem('farm-helper-app-data', JSON.stringify({
      categoryPages: [['Fazenda']],
      resources: [],
      activities: [
        {
          id: 'toque-longo',
          name: 'Excluir por toque longo',
          category: 'Fazenda',
          resources: [{name: 'Madeira', required: 1}],
          tempoConstrucaoSegundos: 60,
          idNotificacao: 'notificacao-atividade-excluida',
        },
        {
          id: 'detalhes',
          name: 'Excluir pelos detalhes',
          category: 'Fazenda',
          resources: [{name: 'Pedra', required: 1}],
          tempoConstrucaoSegundos: 0,
        },
      ],
    }));

    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Atividades'));
    acionarEvento(await tela.findByLabelText('Abrir atividade Excluir por toque longo'), 'longPress');

    await aguardar(() => {
      expect(tela.queryByText('Excluir por toque longo')).toBeNull();
    });
    expect(simulacaoAlerta).toHaveBeenNthCalledWith(
      1,
      'Excluir atividade?',
      expect.stringContaining('Excluir por toque longo'),
      expect.arrayContaining([
        expect.objectContaining({text: 'Cancelar', style: 'cancel'}),
        expect.objectContaining({text: 'Excluir', style: 'destructive', onPress: expect.any(Function)}),
      ]),
    );
    expect(simularCancelamentoNotificacao).toHaveBeenCalledWith('notificacao-atividade-excluida');

    acionarEvento.press(await tela.findByLabelText('Abrir atividade Excluir pelos detalhes'));
    acionarEvento.press(tela.getByRole('button', {name: 'Excluir atividade Excluir pelos detalhes'}));

    await aguardar(() => {
      expect(tela.queryByText('Excluir pelos detalhes')).toBeNull();
    });
    expect(simulacaoAlerta).toHaveBeenCalledTimes(2);
  });

  it('alternates between virtualized activities and pending resources grouped by category', async () => {
    await AsyncStorage.setItem('farm-helper-app-data', JSON.stringify({
      categoryPages: [['Fazenda', 'Mina']],
      resources: [
        {id: 'madeira-fazenda', icon: '*', name: 'Madeira', quantity: 'x5', category: 'Fazenda'},
        {id: 'pedra-fazenda', icon: '#', name: 'Pedra', quantity: 'x3', category: 'Fazenda'},
        {id: 'ferro-mina', icon: '#', name: 'Ferro', quantity: 'x10', category: 'Mina'},
      ],
      activities: [
        {
          id: 'pendente-1',
          name: 'Construir celeiro',
          category: 'Fazenda',
          resources: [{name: 'Madeira', required: 2}, {name: 'Pedra', required: 3}],
          tempoConstrucaoSegundos: 0,
        },
        {
          id: 'pendente-2',
          name: 'Construir ponte',
          category: 'Fazenda',
          resources: [{name: 'Madeira', required: 4}],
          tempoConstrucaoSegundos: 0,
        },
        {
          id: 'pendente-3',
          name: 'Extrair ferro',
          category: 'Mina',
          resources: [{name: 'Ferro', required: 8}],
          tempoConstrucaoSegundos: 0,
        },
        {
          id: 'construindo',
          name: 'Construir moinho',
          category: 'Fazenda',
          resources: [{name: 'Madeira', required: 10}],
          tempoConstrucaoSegundos: 60,
          terminaConstrucaoEm: Date.now() + 60_000,
        },
        {
          id: 'pronta',
          name: 'Construir mina',
          category: 'Mina',
          resources: [{name: 'Madeira', required: 20}],
          tempoConstrucaoSegundos: 60,
          terminaConstrucaoEm: Date.now() - 60_000,
        },
      ],
    }));

    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Atividades'));

    expect(await tela.findByLabelText('Abrir atividade Construir celeiro')).toBeTruthy();
    acionarEvento.press(tela.getByRole('tab', {name: 'Recursos necessários'}));

    expect(tela.queryByText('Construir celeiro')).toBeNull();
    expect(tela.getByText('Fazenda')).toBeTruthy();
    expect(tela.getByText('Mina')).toBeTruthy();
    expect(tela.getByText('Madeira')).toBeTruthy();
    expect(tela.getByText('5/6')).toBeTruthy();
    expect(tela.getByText('3/3')).toBeTruthy();
    expect(tela.getByText('Ferro')).toBeTruthy();
    expect(tela.getByText('10/8')).toBeTruthy();
    expect(tela.getAllByText('✓')).toHaveLength(2);
    expect(tela.queryByText('5/16')).toBeNull();
    expect(tela.queryByText('0/20')).toBeNull();

    acionarEvento.press(tela.getByLabelText('Adicionar unidades de Madeira'));
    acionarEvento.changeText(tela.getByLabelText('Unidades adquiridas de Madeira, obrigatório'), '1');
    acionarEvento.press(tela.getByText('Adicionar'));

    expect(await tela.findByText('6/6')).toBeTruthy();
    expect(tela.getAllByText('✓')).toHaveLength(3);
  });

  it('cria uma atividade, desconta estoque e permite coletar a construção instantânea', async () => {
    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Atividades'));
    acionarEvento.press(tela.getByLabelText('Adicionar categoria ou recurso'));

    acionarEvento.changeText(tela.getByLabelText('Nome da atividade, obrigatório'), 'Construir ponte');
    acionarEvento.press(tela.getByLabelText('Recurso, obrigatório'));
    acionarEvento.press(tela.getByText('Ferro'));
    acionarEvento.changeText(tela.getByLabelText('Quantidade necessária, obrigatório'), '2');
    acionarEvento.press(tela.getByText('Adicionar recurso'));
    acionarEvento.press(tela.getByText('Salvar'));

    acionarEvento.press(await tela.findByLabelText('Abrir atividade Construir ponte'));
    expect(await tela.findAllByText('5/2')).toHaveLength(2);
    acionarEvento.press(tela.getByText('Confirmar'));

    await aguardar(() => {
      expect(tela.getAllByText('3/2')).toHaveLength(2);
      expect(tela.getByText('Coletar')).toBeTruthy();
    });
    acionarEvento.press(tela.getByText('Coletar'));
    await aguardar(() => {
      expect(tela.queryByText('Construir ponte')).toBeNull();
    });
  });

  it('adiciona estoque pelo detalhe e confirma backup/restauração após confirmação explícita', async () => {
    const simulacaoAlerta = jest.spyOn(Alerta, 'alert').mockImplementation((_titulo, _mensagem, botoes) => {
      botoes?.find((botao) => botao.text === 'Fazer backup' || botao.text === 'Restaurar')?.onPress?.();
    });
    simularRestauracaoBackup.mockResolvedValue({
      categoryPages: [['Restaurada']],
      resources: [],
      activities: [],
    });

    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Atividades'));
    acionarEvento.press(tela.getByLabelText('Adicionar categoria ou recurso'));
    acionarEvento.changeText(tela.getByLabelText('Nome da atividade, obrigatório'), 'Construir torre');
    acionarEvento.press(tela.getByLabelText('Recurso, obrigatório'));
    acionarEvento.press(tela.getByText('Madeira'));
    acionarEvento.changeText(tela.getByLabelText('Quantidade necessária, obrigatório'), '20');
    acionarEvento.press(tela.getByText('Adicionar recurso'));
    acionarEvento.press(tela.getByText('Salvar'));

    acionarEvento.press(await tela.findByLabelText('Abrir atividade Construir torre'));
    expect(await tela.findAllByText('18/20')).toHaveLength(2);
    acionarEvento.press(tela.getByLabelText('Adicionar unidades de Madeira'));
    acionarEvento.changeText(tela.getByLabelText('Unidades adquiridas de Madeira, obrigatório'), '2');
    acionarEvento.press(tela.getByText('Adicionar'));
    expect(await tela.findAllByText('20/20')).toHaveLength(2);
    acionarEvento.press(tela.getByLabelText('Fechar atividade'));

    acionarEvento.press(tela.getByText('Fazer backup'));
    await aguardar(() => expect(simularEnvioBackup).toHaveBeenCalledTimes(1));
    expect(simulacaoAlerta).toHaveBeenNthCalledWith(
      1,
      'Salvar backup?',
      expect.stringContaining('backup anterior'),
      expect.arrayContaining([
        expect.objectContaining({text: 'Cancelar', style: 'cancel'}),
        expect.objectContaining({text: 'Fazer backup', style: 'destructive', onPress: expect.any(Function)}),
      ]),
    );
    acionarEvento.press(tela.getByText('Restaurar backup'));
    await aguardar(() => expect(simularRestauracaoBackup).toHaveBeenCalledTimes(1));
    expect(simulacaoAlerta).toHaveBeenCalled();
    simulacaoAlerta.mockRestore();
  });

  it('inicia uma construção temporizada e agenda sua notificação', async () => {
    renderizar(<Aplicativo />);
    acionarEvento.press(await tela.findByText('Atividades'));
    acionarEvento.press(tela.getByLabelText('Adicionar categoria ou recurso'));
    acionarEvento.changeText(tela.getByLabelText('Nome da atividade, obrigatório'), 'Construir moinho');
    acionarEvento.press(tela.getByLabelText('Recurso, obrigatório'));
    acionarEvento.press(tela.getByText('Ferro'));
    acionarEvento.changeText(tela.getByLabelText('Quantidade necessária, obrigatório'), '1');
    acionarEvento.press(tela.getByText('Adicionar recurso'));
    acionarEvento.changeText(tela.getByLabelText('Segundos de construção, opcional'), '2');
    acionarEvento.press(tela.getByText('Salvar'));

    acionarEvento.press(await tela.findByLabelText('Abrir atividade Construir moinho'));
    expect(tela.getByLabelText('Excluir atividade Construir moinho')).toBeTruthy();
    acionarEvento.press(tela.getByText('Confirmar'));

    await aguardar(() => {
      expect(tela.getAllByText('CONSTRUINDO').length).toBeGreaterThan(0);
      expect(tela.queryByLabelText('Excluir atividade Construir moinho')).toBeNull();
      expect(simularAgendamentoNotificacao).toHaveBeenCalledWith(expect.objectContaining({
        content: expect.objectContaining({
          title: 'Construção concluída',
          data: expect.objectContaining({ idAtividade: expect.any(String) }),
        }),
      }));
    });
  });
});
