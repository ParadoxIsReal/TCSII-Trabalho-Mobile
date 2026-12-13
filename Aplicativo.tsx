import {StatusBar} from 'expo-status-bar';
import type {NotificationResponse} from 'expo-notifications/build/Notifications.types';
import {SchedulableTriggerInputTypes} from 'expo-notifications/build/Notifications.types';
import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponseAsync,
  getLastNotificationResponseAsync,
} from 'expo-notifications/build/NotificationsEmitter';
import {getPermissionsAsync, requestPermissionsAsync} from 'expo-notifications/build/NotificationPermissions';
import {setNotificationHandler} from 'expo-notifications/build/NotificationsHandler';
import {scheduleNotificationAsync} from 'expo-notifications/build/scheduleNotificationAsync';
import {cancelScheduledNotificationAsync} from 'expo-notifications/build/cancelScheduledNotificationAsync';
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {ProvedorDadosAplicativo, useDadosAplicativo} from './codigo-fonte/funcionalidades/dados-aplicativo/ProvedorDadosAplicativo';
import type {Atividade, Recurso} from './codigo-fonte/funcionalidades/dados-aplicativo/tipos';
import {formatarDuracao} from './codigo-fonte/funcionalidades/atividades/formatarDuracao';
import {
  enviarDadosBackupAoSupabase,
  obterClienteSupabase,
  restaurarDadosBackupDoSupabase,
} from './codigo-fonte/servicos/backupSupabase';
import {createNavigationContainerRef, NavigationContainer} from '@react-navigation/native';
import {createNativeStackNavigator, NativeStackNavigationProp} from '@react-navigation/native-stack';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {Alert,Animated,AppState,FlatList,KeyboardAvoidingView,Modal,  Platform,Pressable,PanResponder,ScrollView,StyleSheet,Text,TextInput,View} from 'react-native';

// ==================== Navegação e tipos ====================
// Nomes das quatro áreas acessíveis pela navegação principal.
type TelaAplicativo = 'home' | 'tutorials' | 'setup' | 'tracking';

// Tipagem das rotas: permite ao TypeScript validar nomes de telas e parâmetros de navegação.
// Contrato de parâmetros das rotas: evita navegar para uma tela com dados incompatíveis.
type ParametrosDasRotas = {
  home: undefined;
  tutorials: undefined;
  setup: undefined;
  tracking: {idAtividade?: string} | undefined;
};

type LinhaRecursoNecessario =
  | {key: string; tipo: 'categoria'; categoria: string}
  | {key: string; tipo: 'recurso'; categoria: string; nome: string; quantidade: number};

const NavegadorRotas = createNativeStackNavigator<ParametrosDasRotas>();
const referenciaNavegacao = createNavigationContainerRef<ParametrosDasRotas>();

function obterHorarioAtual(): number {
  return Date.now();
}

function obterListaRecursosNecessarios(activities: Atividade[]): LinhaRecursoNecessario[] {
  const recursosPorCategoria = new Map<string, Map<string, number>>();

  activities
    .filter((activity) => activity.terminaConstrucaoEm === undefined)
    .forEach((activity) => {
      let recursos = recursosPorCategoria.get(activity.category);
      if (recursos === undefined) {
        recursos = new Map<string, number>();
        recursosPorCategoria.set(activity.category, recursos);
      }

      activity.resources.forEach((resource) => {
        recursos.set(resource.name, (recursos.get(resource.name) ?? 0) + resource.required);
      });
    });

  return Array.from(recursosPorCategoria.entries()).flatMap(([categoria, recursos]) => [
    {key: JSON.stringify(['categoria', categoria]), tipo: 'categoria' as const, categoria},
    ...Array.from(recursos.entries()).map(([nome, quantidade]) => ({
      key: JSON.stringify(['recurso', categoria, nome]),
      tipo: 'recurso' as const,
      categoria,
      nome,
      quantidade,
    })),
  ]);
}

// ===== Configuração para exibir notificações locais com o app aberto =====
setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// Cartões da tela inicial: altere título, descrição, etapa e símbolo aqui.
const acoesTelaInicial: {
  screen: Exclude<TelaAplicativo, 'home'>;
  eyebrow: string;
  titulo: string;
  description: string;
  icon: string;
}[] = [
  {
    screen: 'tutorials',
    eyebrow: 'PRIMEIROS PASSOS',
    titulo: 'Ver tutoriais',
    description: 'Aprenda a organizar seu jogo em poucos passos.',
    icon: '?',
  },
  {
    screen: 'setup',
    eyebrow: 'ORGANIZAR',
    titulo: 'Categorias e recursos',
    description: 'Crie um jogo, seus recursos e as atividades desejadas.',
    icon: '+',
  },
  {
    screen: 'tracking',
    eyebrow: 'ACOMPANHAR',
    titulo: 'Atividades',
    description: 'Veja o que falta e atualize seu estoque rapidamente.',
    icon: '☑',
  },
];

// ==================== Navegador principal ====================
// Componente raiz: controla sessão, notificações e montagem da navegação.
export default function Aplicativo() {
  const [navegacaoPronta, setNavegacaoPronta] = useState(false);
  const [idAtividadePendente, setIdAtividadePendente] = useState<string | null>(null);

  // Mantém a renovação do JWT ativa em primeiro plano e pausa ao sair do app.
  useEffect(() => {
    const cliente = obterClienteSupabase();
    if (cliente === null) {
      return undefined;
    }

    const atualizarSessao = (state: string | null | undefined) => {
      if (state === 'active') {
        cliente.auth.startAutoRefresh();
      } else {
        cliente.auth.stopAutoRefresh();
      }
    };
    const inscricaoAppState = AppState.addEventListener('change', atualizarSessao);
    atualizarSessao(AppState.currentState);

    return () => {
      inscricaoAppState.remove();
      cliente.auth.stopAutoRefresh();
    };
  }, []);

  // ===== Abertura de atividade a partir de uma notificação =====
  useEffect(() => {
    const tratarRespostaNotificacao = (resposta: NotificationResponse) => {
      const dadosNotificacao = resposta.notification.request.content.data;
      const idAtividade = dadosNotificacao?.idAtividade ?? dadosNotificacao?.activityId;
      if (typeof idAtividade === 'string') {
        setIdAtividadePendente(idAtividade);
      }
    };
    const inscricaoRespostaNotificacao = addNotificationResponseReceivedListener(tratarRespostaNotificacao);

    getLastNotificationResponseAsync()
      .then((resposta) => {
        if (resposta !== null) {
          tratarRespostaNotificacao(resposta);
          return clearLastNotificationResponseAsync();
        }
        return undefined;
      })
      .catch((erro: unknown) => {
        console.warn('Não foi possível recuperar a abertura pela notificação.', erro);
      });

    return () => inscricaoRespostaNotificacao.remove();
  }, []);

  // Aguarda o navegador ficar pronto antes de abrir a rota recebida.
  useEffect(() => {
    if (!navegacaoPronta || idAtividadePendente === null) {
      return;
    }

    referenciaNavegacao.navigate('tracking', {idAtividade: idAtividadePendente});
    // Limpa o identificador para permitir abrir novamente a mesma atividade por notificação.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIdAtividadePendente(null);
  }, [navegacaoPronta, idAtividadePendente]);

  return (
    <ProvedorDadosAplicativo>
      <SafeAreaProvider>
        <NavigationContainer ref={referenciaNavegacao} onReady={() => setNavegacaoPronta(true)}>
          <NavegadorRotas.Navigator initialRouteName="home" screenOptions={{ headerShown: false }}>
            <NavegadorRotas.Screen name="home">
              {(props) => <ConteudoAplicativo screen="home" navigation={props.navigation} />}
            </NavegadorRotas.Screen>
            <NavegadorRotas.Screen name="tutorials">
              {(props) => <ConteudoAplicativo screen="tutorials" navigation={props.navigation} />}
            </NavegadorRotas.Screen>
            <NavegadorRotas.Screen name="setup">
              {(props) => <ConteudoAplicativo screen="setup" navigation={props.navigation} />}
            </NavegadorRotas.Screen>
            <NavegadorRotas.Screen name="tracking">
              {(props) => (
                <ConteudoAplicativo
                  screen="tracking"
                  idAtividade={props.route.params?.idAtividade}
                  navigation={props.navigation}
                />
              )}
            </NavegadorRotas.Screen>
          </NavegadorRotas.Navigator>
        </NavigationContainer>
      </SafeAreaProvider>
    </ProvedorDadosAplicativo>
  );
}

// Dados compartilhados pelo botão de backup/restauração nas duas telas.
// Dados enviados ao Supabase e recebidos ao restaurar o backup.
type DadosBackupSupabase = {
  categoryPages: string[][];
  resources: Recurso[];
  activities: Atividade[];
};

// Botão compartilhado pelas telas: envia ou restaura o estado remoto.
function BotaoBackupSupabase({data, onRestore}: {data: DadosBackupSupabase; onRestore: (data: DadosBackupSupabase) => void}) {
  const [status, setStatus] = useState<'idle' | 'loading' | 'restoring' | 'success' | 'error' | 'empty'>('idle');
  const [message, setMessage] = useState('');
  const hasData = data.categoryPages.some((page) => page.length > 0)
    || data.resources.length > 0
    || data.activities.length > 0;

  // Envia o estado completo do app para o registro do usuário atual.
  const salvarBackup = async () => {
    if (status === 'loading' || status === 'restoring') {
      return;
    }

    if (!hasData) {
      setStatus('empty');
      setMessage('Não há dados para salvar no backup.');
      return;
    }

    setStatus('loading');
    setMessage('Enviando backup...');

    try {
      await enviarDadosBackupAoSupabase(data);
      setStatus('success');
      setMessage('Backup salvo no Supabase.');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? `Falha no backup: ${error.message}` : 'Falha ao enviar o backup.');
    }
  };

  // Confirma antes de substituir o backup remoto desta instalação.
  const confirmarBackup = () => {
    if (status === 'loading' || status === 'restoring') {
      return;
    }

    if (!hasData) {
      void salvarBackup();
      return;
    }

    Alert.alert(
      'Salvar backup?',
      'O backup anterior desta instalação será substituído pelos dados locais atuais. Deseja continuar?',
      [
        {text: 'Cancelar', style: 'cancel'},
        {text: 'Fazer backup', style: 'destructive', onPress: () => { void salvarBackup(); }},
      ],
    );
  };

  // Busca o registro e aplica seus dados somente depois da confirmação.
  const restaurarBackup = async () => {
    if (status === 'loading' || status === 'restoring') {
      return;
    }

    setStatus('restoring');
    setMessage('Buscando backup...');

    try {
      const backup = await restaurarDadosBackupDoSupabase();
      if (backup === null) {
        setStatus('empty');
        setMessage('Não há backup salvo para esta instalação.');
        return;
      }

      onRestore(backup);
      setStatus('success');
      setMessage('Backup restaurado. Os dados locais foram substituídos.');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? `Falha ao restaurar: ${error.message}` : 'Falha ao restaurar o backup.');
    }
  };

  // A confirmação evita substituir dados locais por um toque acidental.
  const confirmarRestauracao = () => {
    Alert.alert(
      'Restaurar backup?',
      'Os dados locais serão substituídos pelos dados do backup. Esta ação não pode ser desfeita.',
      [
        {text: 'Cancelar', style: 'cancel'},
        {text: 'Restaurar', style: 'destructive', onPress: () => { void restaurarBackup(); }},
      ],
    );
  };

  const operacaoEmAndamento = status === 'loading' || status === 'restoring';

  return (
    <View style={styles.areaBackup}>
      <View style={styles.acoesBackup}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{disabled: operacaoEmAndamento}}
          disabled={operacaoEmAndamento}
          onPress={confirmarBackup}
          style={({pressed}) => [styles.botaoBackup, operacaoEmAndamento && styles.botaoBackupCarregando, pressed && styles.botaoPressionado]}
        >
          <Text style={styles.textoBotaoBackup}>Fazer backup</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{disabled: operacaoEmAndamento}}
          disabled={operacaoEmAndamento}
          onPress={confirmarRestauracao}
          style={({pressed}) => [styles.botaoBackup, operacaoEmAndamento && styles.botaoBackupCarregando, pressed && styles.botaoPressionado]}
        >
          <Text style={styles.textoBotaoBackup}>Restaurar backup</Text>
        </Pressable>
      </View>
      {message.length > 0 && (
        <Text style={[
          styles.mensagemBackup,
          status === 'success' && styles.mensagemBackupSucesso,
          (status === 'error' || status === 'empty') && styles.mensagemBackupErro,
        ]}>
          {message}
        </Text>
      )}
    </View>
  );
}

// ==================== Estado, regras e telas ====================
// Conteúdo compartilhado das telas: mantém regras locais e apresenta a UI correspondente.
function ConteudoAplicativo({
  screen,
  idAtividade,
  navigation,
}: {
  screen: TelaAplicativo;
  idAtividade?: string;
  navigation: NativeStackNavigationProp<ParametrosDasRotas>;
}) {
  // ===== Estado da tela Categorias e recursos =====
  // Listas persistidas são compartilhadas; seleção, paginação e valores dos modais são locais.
  const {
    categoryPages,
    setCategoryPages,
    resources,
    setResources,
    activities,
    setActivities,
  } = useDadosAplicativo();

  // Atualiza o contexto; o provider persiste as listas restauradas no AsyncStorage.
  const aplicarBackupRestaurado = (backup: DadosBackupSupabase) => {
    setCategoryPages(backup.categoryPages);
    setResources(backup.resources);
    setActivities(backup.activities);
  };
  const [categoryPage, setCategoryPage] = useState(0);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [entryModalVisible, setEntryModalVisible] = useState(false);
  const [confirmacaoLimpezaRecursosVisivel, setConfirmacaoLimpezaRecursosVisivel] = useState(false);
  const [entryModalTab, setEntryModalTab] = useState<'category' | 'resource'>('category');
  const [categoryModalMode, setCategoryModalMode] = useState<'add' | 'edit'>('add');
  const [categoryName, setCategoryName] = useState('');
  const [resourceModalMode, setResourceModalMode] = useState<'add' | 'edit'>('add');
  const [editingResourceId, setEditingResourceId] = useState<string | null>(null);
  const [resourceName, setResourceName] = useState('');
  const [resourceQuantity, setResourceQuantity] = useState('');
  const [resourceCategory, setResourceCategory] = useState('');
  const [resourceDropdownOpen, setResourceDropdownOpen] = useState(false);

  // ===== Estado da tela Atividades =====
  // Lista, detalhe aberto, expansão do estoque e campos de criação/adição.
  const [activityDetails, setActivityDetails] = useState<Atividade | null>(null);
  const [abaAtividades, setAbaAtividades] = useState<'atividades' | 'recursos'>('atividades');
  // Campos e relógio usados pelo cadastro e acompanhamento das construções.
  const [horasConstrucao, setHorasConstrucao] = useState('');
  const [minutosConstrucao, setMinutosConstrucao] = useState('');
  const [segundosConstrucao, setSegundosConstrucao] = useState('');
  const [horarioAtual, setHorarioAtual] = useState(obterHorarioAtual);
  const [expandedInventoryResourceId, setExpandedInventoryResourceId] = useState<string | null>(null);
  const [acquiredQuantity, setAcquiredQuantity] = useState('');
  const [activityModalVisible, setActivityModalVisible] = useState(false);
  const [activityName, setActivityName] = useState('');
  const [activityCategory, setActivityCategory] = useState('');
  const [activityCategoryDropdownOpen, setActivityCategoryDropdownOpen] = useState(false);
  const [activityResourceName, setActivityResourceName] = useState('');
  const [activityResourceQuantity, setActivityResourceQuantity] = useState('');
  const [activityResourceDropdownOpen, setActivityResourceDropdownOpen] = useState(false);
  const [selectedActivityResources, setSelectedActivityResources] = useState<Atividade['resources']>([]);
  const [feedback, setFeedback] = useState<{ mensagem: string; tipo: 'sucesso' | 'cancelado' } | null>(null);
  const [categoryBoxWidth, setCategoryBoxWidth] = useState(0);
  const idsAtividadesIniciando = useRef(new Set<string>());
  // useRef preserva referências mutáveis sem provocar uma nova renderização.
  const categoryPageRef = useRef(categoryPage);
  const categoryPagesRef = useRef(categoryPages);
  const categoryBoxWidthRef = useRef(categoryBoxWidth);
  // Animated.Value mantém a posição do trilho animado entre atualizações da tela.
  const [categoryTrackX] = useState(() => new Animated.Value(0));
  const linhasRecursosNecessarios = useMemo(
    () => obterListaRecursosNecessarios(activities),
    [activities],
  );

  useLayoutEffect(() => {
    categoryPageRef.current = categoryPage;
    categoryPagesRef.current = categoryPages;
    categoryBoxWidthRef.current = categoryBoxWidth;
  }, [categoryBoxWidth, categoryPage, categoryPages]);

  // ===== Aviso temporário e medidas da paginação =====
  useEffect(() => {
    if (feedback === null) {
      return undefined;
    }

    const timeout = setTimeout(() => setFeedback(null), 2600); // Numero 2600 é quanto ms fica visivel o aviso
    return () => clearTimeout(timeout); // Limpa o timer ao desmontar ou quando feedback muda.
  }, [feedback]);

  // Abre o detalhe solicitado pela notificação e consome o parâmetro da rota.
  useEffect(() => {
    if (screen !== 'tracking' || idAtividade === undefined) {
      return;
    }

    const atividade = activities.find((item) => item.id === idAtividade);
    if (atividade !== undefined) {
      // Aplica o destino solicitado pela notificação depois que a rota é montada.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActivityDetails(atividade);
      setExpandedInventoryResourceId(null);
      setAcquiredQuantity('');
    }
    navigation.setParams({idAtividade: undefined});
  }, [activities, idAtividade, navigation, screen]);

  // Atualiza a contagem regressiva somente enquanto a tela de atividades está aberta.
  useEffect(() => {
    if (screen !== 'tracking') {
      return undefined;
    }

    const hasRunningConstruction = activities.some((activity) => (
      activity.terminaConstrucaoEm !== undefined && activity.terminaConstrucaoEm > obterHorarioAtual()
    ));
    if (!hasRunningConstruction) {
      return undefined;
    }

    const timer = setInterval(() => setHorarioAtual(obterHorarioAtual()), 1000);
    return () => clearInterval(timer);
  }, [activities, screen]);

  // ===== Modal de categoria: abrir, fechar, criar e renomear =====
  const abrirModalCategoria = (modo: 'add' | 'edit') => {
    setEntryModalTab('category');
    setCategoryModalMode(modo);
    setCategoryName(modo === 'edit' && selectedCategory !== null ? selectedCategory : '');
    setEntryModalVisible(true);
  };
  const fecharModalCategoria = (mostrarFeedback = true) => {
    setEntryModalVisible(false);
    setCategoryName('');

    if (mostrarFeedback) {
      setFeedback({ mensagem: 'Operação cancelada', tipo: 'cancelado' });
    }
  };
  const salvarCategoria = () => {
    const trimmedName = categoryName.trim();

    if (trimmedName.length === 0) {
      return;
    }

    if (categoryModalMode === 'edit' && selectedCategory !== null) {
      // Renomear mantém recursos e atividades vinculados à categoria selecionada.
      setCategoryPages((currentPages) => currentPages.map((page) => page.map((category) => (
        category === selectedCategory ? trimmedName : category
      ))));
      setResources((currentResources) => currentResources.map((resource) => (
        resource.category === selectedCategory
          ? { ...resource, category: trimmedName }
          : resource
      )));
      setActivities((currentActivities) => currentActivities.map((activity) => (
        activity.category === selectedCategory
          ? { ...activity, category: trimmedName }
          : activity
      )));
      setSelectedCategory(trimmedName);
    } else {
      const lastPageIndex = categoryPages.length - 1;
      const nextPage = lastPageIndex < 0
        ? 0
        : categoryPages[lastPageIndex].length >= 6
          ? categoryPages.length
          : lastPageIndex;

      setCategoryPages((currentPages) => {
        const updatedPages = currentPages.map((page) => [...page]);

        if (updatedPages.length === 0) {
          return [[trimmedName]];
        }

        const currentLastPageIndex = updatedPages.length - 1;

        if (updatedPages[currentLastPageIndex].length >= 6) {
          updatedPages.push([trimmedName]);
        } else {
          updatedPages[currentLastPageIndex].push(trimmedName);
        }

        return updatedPages;
      });
      animarParaPaginaCategoria(nextPage);
    }

    fecharModalCategoria(false);
    setFeedback({
      mensagem: categoryModalMode === 'edit'
        ? 'Categoria alterada com sucesso'
        : 'Categoria adicionada com sucesso',
      tipo: 'sucesso',
    });
  };
  // ===== Exclusão em cascata de categoria e dados dependentes =====
  const excluirCategoria = () => {
    if (selectedCategory === null) {
      return;
    }

    const categoryToDelete = selectedCategory;
    // Remove páginas que ficaram vazias e mantém o índice dentro do novo intervalo.
    const updatedPages = categoryPages
      .map((page) => page.filter((category) => category !== categoryToDelete))
      .filter((page) => page.length > 0);
    const nextPage = Math.min(categoryPage, Math.max(updatedPages.length - 1, 0));
    activities
      .filter((activity) => activity.category === categoryToDelete)
      .forEach(cancelarNotificacaoAtividade);

    setCategoryPages(updatedPages);
    setCategoryPage(nextPage);
    categoryPagesRef.current = updatedPages;
    categoryPageRef.current = nextPage;
    categoryTrackX.setValue(-nextPage * categoryBoxWidthRef.current);
    setSelectedCategory(null);
    // Recursos e atividades não podem ficar referenciando a categoria removida.
    setResources((currentResources) => currentResources.filter((resource) => resource.category !== categoryToDelete));
    setActivities((currentActivities) => currentActivities.filter((activity) => activity.category !== categoryToDelete));
    setFeedback({ mensagem: 'Categoria e conteúdos associados excluídos', tipo: 'sucesso' });
  };
  // ===== Exclusão de recursos e atividades que dependem deles =====
  const excluirRecursos = (resourcesToDelete: Recurso[]) => {
    if (resourcesToDelete.length === 0) {
      return;
    }

    // IDs removem os registros exatos; categoria + nome preserva recursos homônimos de outros jogos.
    const resourceIdsToDelete = new Set(resourcesToDelete.map((resource) => resource.id));
    const resourceKeysToDelete = new Set(resourcesToDelete.map((resource) => `${resource.category}\u0000${resource.name}`));
    activities
      .filter((activity) => (
        activity.resources.some((resource) => resourceKeysToDelete.has(`${activity.category}\u0000${resource.name}`))
      ))
      .forEach(cancelarNotificacaoAtividade);

    setResources((currentResources) => currentResources.filter((resource) => !resourceIdsToDelete.has(resource.id)));
    setActivities((currentActivities) => currentActivities.filter((activity) => (
      !activity.resources.some((resource) => resourceKeysToDelete.has(`${activity.category}\u0000${resource.name}`))
    )));
  };
  const excluirRecurso = (recurso: Recurso) => {
    excluirRecursos([recurso]);
    setFeedback({ mensagem: 'Recurso e atividades associadas excluídos', tipo: 'sucesso' });
  };
  // ===== Limpeza dos recursos visíveis com confirmação =====
  const limparListaRecursos = () => {
    if (visibleResources.length === 0) {
      return;
    }

    setConfirmacaoLimpezaRecursosVisivel(true);
  };
  // Executa a exclusão somente depois da confirmação explícita.
  const confirmarLimpezaListaRecursos = () => {
    setConfirmacaoLimpezaRecursosVisivel(false);
    excluirRecursos(visibleResources);
    setFeedback({ mensagem: 'Recursos visíveis e atividades associadas excluídos', tipo: 'sucesso' });
  };
  // ===== Modal de recurso: preencher campos para criar ou editar =====
  const abrirModalRecurso = (modo: 'add' | 'edit', resource?: Recurso) => {
    setEntryModalTab('resource');
    setResourceModalMode(modo);
    setEditingResourceId(resource?.id ?? null);
    setResourceName(resource?.name ?? '');
    setResourceQuantity(resource?.quantity.replace(/^x/, '') ?? '');
    setResourceCategory(resource?.category ?? selectedCategory ?? categoryPages[0]?.[0] ?? '');
    setResourceDropdownOpen(false);
    setEntryModalVisible(true);
  };
  // Fechar também limpa valores antigos para a próxima abertura do formulário.
  const fecharModalRecurso = (mostrarFeedback = true) => {
    setEntryModalVisible(false);
    setEditingResourceId(null);
    setResourceName('');
    setResourceQuantity('');
    setResourceCategory('');
    setResourceDropdownOpen(false);

    if (mostrarFeedback) {
      setFeedback({ mensagem: 'Operação cancelada', tipo: 'cancelado' });
    }
  };
  // Valida os campos e atualiza o recurso existente ou adiciona um novo.
  const salvarRecurso = () => {
    const trimmedName = resourceName.trim();
    const trimmedQuantity = resourceQuantity.trim();

    if (trimmedName.length === 0 || trimmedQuantity.length === 0 || resourceCategory.length === 0) {
      return;
    }

    if (resourceModalMode === 'edit' && editingResourceId !== null) {
      setResources((currentResources) => currentResources.map((resource) => (
        resource.id === editingResourceId
          ? { ...resource, name: trimmedName, quantity: `x${trimmedQuantity}`, category: resourceCategory }
          : resource
      )));
    } else {
      setResources((currentResources) => [
        ...currentResources,
        {
          id: `resource-${obterHorarioAtual()}`,
          icon: '*',
          name: trimmedName,
          quantity: `x${trimmedQuantity}`,
          category: resourceCategory,
        },
      ]);
    }

    fecharModalRecurso(false);
    setFeedback({
      mensagem: resourceModalMode === 'edit'
        ? 'Recurso alterado com sucesso'
        : 'Recurso adicionado com sucesso',
      tipo: 'sucesso',
    });
  };
  // Trocar de aba inicia um formulário novo, sem reaproveitar dados de edição.
  const alternarAbaCadastro = (tab: 'category' | 'resource') => {
    if (tab === entryModalTab) {
      return;
    }

    setEntryModalTab(tab);
    setCategoryModalMode('add');
    setCategoryName('');
    setResourceModalMode('add');
    setEditingResourceId(null);
    setResourceName('');
    setResourceQuantity('');
    setResourceCategory(selectedCategory ?? categoryPages[0]?.[0] ?? '');
    setResourceDropdownOpen(false);
  };
  // O botão flutuante abre o formulário compartilhado começando pela aba Categoria.
  const abrirModalCadastro = () => {
    setEntryModalTab('category');
    setCategoryModalMode('add');
    setCategoryName('');
    setEntryModalVisible(true);
  };

  // ===== Modal de atividade: abrir, limpar, selecionar e salvar =====
  const abrirModalAtividade = () => {
    setActivityName('');
    setActivityCategory(selectedCategory ?? categoryPages[0]?.[0] ?? '');
    setHorasConstrucao('');
    setMinutosConstrucao('');
    setSegundosConstrucao('');
    setActivityCategoryDropdownOpen(false);
    setActivityResourceName('');
    setActivityResourceQuantity('');
    setActivityResourceDropdownOpen(false);
    setSelectedActivityResources([]);
    setActivityModalVisible(true);
  };
  const fecharModalAtividade = (mostrarFeedback = true) => {
    setActivityModalVisible(false);
    setActivityName('');
    setActivityCategory('');
    setHorasConstrucao('');
    setMinutosConstrucao('');
    setSegundosConstrucao('');
    setActivityCategoryDropdownOpen(false);
    setActivityResourceName('');
    setActivityResourceQuantity('');
    setActivityResourceDropdownOpen(false);
    setSelectedActivityResources([]);

    if (mostrarFeedback) {
      setFeedback({ mensagem: 'Operação cancelada', tipo: 'cancelado' });
    }
  };
  const alterarCategoriaAtividade = (category: string) => {
    // Trocar categoria limpa seleções anteriores, pois os recursos são específicos do jogo.
    setActivityCategory(category);
    setSelectedActivityResources([]);
    setActivityResourceName('');
    setActivityResourceQuantity('');
    setActivityCategoryDropdownOpen(false);
    setActivityResourceDropdownOpen(false);
  };
  const adicionarRecursoAtividade = () => {
    const trimmedName = activityResourceName.trim();
    const quantity = Number(activityResourceQuantity);
    const alreadyAdded = selectedActivityResources.some((resource) => resource.name === trimmedName);

    if (trimmedName.length === 0 || !Number.isFinite(quantity) || quantity <= 0 || alreadyAdded) {
      return;
    }

    setSelectedActivityResources((currentResources) => [
      ...currentResources,
      { name: trimmedName, required: quantity },
    ]);
    setActivityResourceName('');
    setActivityResourceQuantity('');
    setActivityResourceDropdownOpen(false);
  };
  const salvarAtividade = () => {
    const trimmedName = activityName.trim();
    const horas = Number(horasConstrucao);
    const minutos = Number(minutosConstrucao);
    const segundos = Number(segundosConstrucao);
    // Horas aceitam até dois dígitos; minutos e segundos seguem o padrão de relógio.
    const tempoConstrucaoValido = (
      Number.isInteger(horas) && horas >= 0 && horas <= 99
      && Number.isInteger(minutos) && minutos >= 0 && minutos <= 59
      && Number.isInteger(segundos) && segundos >= 0 && segundos <= 59
    );

    if (
      trimmedName.length === 0
      || activityCategory.length === 0
      || selectedActivityResources.length === 0
      || !tempoConstrucaoValido
    ) {
      return;
    }

    const tempoConstrucaoSegundos = horas * 3600 + minutos * 60 + segundos;
    setActivities((currentActivities) => [
      ...currentActivities,
      {
        id: `${obterHorarioAtual()}-${Math.random().toString(36).slice(2)}`,
        name: trimmedName,
        category: activityCategory,
        resources: selectedActivityResources,
        tempoConstrucaoSegundos,
      },
    ]);
    fecharModalAtividade(false);
    setFeedback({ mensagem: 'Atividade adicionada com sucesso', tipo: 'sucesso' });
  };
  // ===== Detalhe, estoque e ciclo de construção da atividade =====
  // A busca usa categoria + nome para não misturar recursos homônimos.
  const obterQuantidadeRecursoDisponivel = (category: string, name: string) => {
    const resource = resources.find((item) => item.category === category && item.name === name);
    return Number(resource?.quantity.replace(/^x/, '') ?? 0);
  };
  const detalhesAtividadeConcluidos = activityDetails !== null && activityDetails.resources.every((item) => (
    obterQuantidadeRecursoDisponivel(activityDetails.category, item.name) >= item.required
  ));
  const fecharDetalhesAtividade = () => {
    setActivityDetails(null);
    setExpandedInventoryResourceId(null);
    setAcquiredQuantity('');
  };
  // Inicia a construção imediatamente; a notificação é complementar ao temporizador.
  const iniciarConstrucaoAtividade = async () => {
    if (
      activityDetails === null
      || activityDetails.terminaConstrucaoEm !== undefined
      || idsAtividadesIniciando.current.has(activityDetails.id)
    ) {
      return;
    }

    const atividadeParaIniciar = activityDetails;
    idsAtividadesIniciando.current.add(atividadeParaIniciar.id);
    try {
      const temRecursosSuficientes = atividadeParaIniciar.resources.every((item) => (
        obterQuantidadeRecursoDisponivel(atividadeParaIniciar.category, item.name) >= item.required
      ));
      if (!temRecursosSuficientes) {
        setFeedback({mensagem: 'Ainda faltam recursos para concluir esta atividade.', tipo: 'cancelado'});
        return;
      }

      const inicioEm = obterHorarioAtual();
      const terminaConstrucaoEm = inicioEm + atividadeParaIniciar.tempoConstrucaoSegundos * 1000;

      setResources((currentResources) => currentResources.map((resource) => {
        if (resource.category !== atividadeParaIniciar.category) {
          return resource;
        }
        const required = atividadeParaIniciar.resources.find((item) => item.name === resource.name)?.required;
        if (required === undefined) {
          return resource;
        }
        return {
          ...resource,
          quantity: `x${Number(resource.quantity.replace(/^x/, '')) - required}`,
        };
      }));

      const atividadeAtualizada = {...atividadeParaIniciar, terminaConstrucaoEm};
      setActivities((currentActivities) => currentActivities.map((activity) => (
        activity.id === atividadeAtualizada.id ? atividadeAtualizada : activity
      )));
      setActivityDetails(atividadeAtualizada);
      setHorarioAtual(inicioEm);
      setFeedback({mensagem: 'Atividade confirmada; construção iniciada.', tipo: 'sucesso'});

      if (atividadeParaIniciar.tempoConstrucaoSegundos > 0) {
        try {
          const permissoesAtuais = await getPermissionsAsync();
          const permissoes = permissoesAtuais.granted
            ? permissoesAtuais
            : await requestPermissionsAsync();
          if (!permissoes.granted) {
            setFeedback({
              mensagem: 'Construção iniciada, mas notificações estão desativadas.',
              tipo: 'cancelado',
            });
            return;
          }

          const idNotificacao = await scheduleNotificationAsync({
            content: {
              title: 'Construção concluída',
              body: `${atividadeParaIniciar.name} está pronta para coletar.`,
              data: {idAtividade: atividadeParaIniciar.id},
            },
            trigger: {
              type: SchedulableTriggerInputTypes.TIME_INTERVAL,
              seconds: Math.max(1, Math.ceil((terminaConstrucaoEm - obterHorarioAtual()) / 1000)),
            },
          });
          setActivities((currentActivities) => currentActivities.map((activity) => (
            activity.id === atividadeParaIniciar.id
              ? {...activity, idNotificacao}
              : activity
          )));
          setActivityDetails((currentActivity) => (
            currentActivity?.id === atividadeParaIniciar.id
              ? {...currentActivity, idNotificacao}
              : currentActivity
          ));
        } catch (error) {
          console.warn('Não foi possível agendar a notificação da atividade.', error);
          setFeedback({
            mensagem: `Construção iniciada, mas a notificação falhou: ${error instanceof Error ? error.message : String(error)}`,
            tipo: 'cancelado',
          });
        }
      }
    } finally {
      idsAtividadesIniciando.current.delete(atividadeParaIniciar.id);
    }
  };
  // Remove a atividade pronta e cancela qualquer aviso que ainda esteja agendado.
  const coletarAtividade = () => {
    if (activityDetails === null || activityDetails.terminaConstrucaoEm === undefined || activityDetails.terminaConstrucaoEm > obterHorarioAtual()) {
      return;
    }

    cancelarNotificacaoAtividade(activityDetails);
    setActivities((currentActivities) => currentActivities.filter((activity) => activity.id !== activityDetails.id));
    fecharDetalhesAtividade();
    setFeedback({mensagem: 'Atividade coletada e removida.', tipo: 'sucesso'});
  };
  const cancelarNotificacaoAtividade = (atividade: Atividade) => {
    if (atividade.idNotificacao === undefined) {
      return;
    }
    cancelScheduledNotificationAsync(atividade.idNotificacao).catch((erro: unknown) => {
      console.warn('Não foi possível cancelar a notificação da atividade removida.', erro);
    });
  };
  const excluirAtividade = (atividade: Atividade) => {
    cancelarNotificacaoAtividade(atividade);
    setActivities((currentActivities) => currentActivities.filter((item) => item.id !== atividade.id));
    if (activityDetails?.id === atividade.id) {
      fecharDetalhesAtividade();
    }
    setFeedback({mensagem: 'Atividade excluída.', tipo: 'sucesso'});
  };
  const confirmarExclusaoAtividade = (atividade: Atividade) => {
    Alert.alert(
      'Excluir atividade?',
      `A atividade "${atividade.name}" será removida. Recursos já consumidos não serão devolvidos. Esta ação não pode ser desfeita.`,
      [
        {text: 'Cancelar', style: 'cancel'},
        {text: 'Excluir', style: 'destructive', onPress: () => excluirAtividade(atividade)},
      ],
    );
  };
  // Soma unidades adquiridas ao recurso do inventário da categoria informada.
  const adicionarQuantidadeAdquirida = (category: string, name: string) => {
    const quantityToAdd = Number(acquiredQuantity);
    const matchingResource = resources.find((resource) => (
      resource.category === category
      && resource.name === name
    ));

    if (matchingResource === undefined || !Number.isSafeInteger(quantityToAdd) || quantityToAdd <= 0) {
      return;
    }

    // Atualização funcional usa o estado mais recente, evitando capturar um valor antigo do closure.
    setResources((currentResources) => currentResources.map((resource) => (
      resource.id === matchingResource.id
        ? { ...resource, quantity: `x${Number(resource.quantity.replace(/^x/, '')) + quantityToAdd}` }
        : resource
    )));
    setExpandedInventoryResourceId(null);
    setAcquiredQuantity('');
  };
  const alternarFormularioAdicaoEstoque = (resourceId: string) => {
    setExpandedInventoryResourceId((currentId) => (
      currentId === resourceId ? null : resourceId
    ));
    setAcquiredQuantity('');
  };
  const renderFormularioAdicaoEstoque = (category: string, name: string, resourceId?: string) => {
    if (resourceId === undefined || expandedInventoryResourceId !== resourceId) {
      return null;
    }

    return (
      <View style={styles.formularioAdicionarEstoque}>
        <View style={styles.conteudoFlexivel}>
          <Text style={styles.rotuloCampoModal}>
            Unidades obtidas<Text style={styles.asteriscoObrigatorio}> *</Text>
          </Text>
          <TextInput
            accessibilityLabel={`Unidades adquiridas de ${name}, obrigatório`}
            keyboardType="numeric"
            maxLength={12}
            onChangeText={(value) => setAcquiredQuantity(value.replace(/[^0-9]/g, ''))}
            onSubmitEditing={() => adicionarQuantidadeAdquirida(category, name)}
            placeholder="Unidades obtidas"
            placeholderTextColor="#B8B4C6"
            returnKeyType="done"
            style={styles.campoQuantidadeAdquirida}
            value={acquiredQuantity}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={acquiredQuantity.length === 0 || Number(acquiredQuantity) <= 0}
          onPress={() => adicionarQuantidadeAdquirida(category, name)}
          style={({ pressed }) => [
            styles.botaoConfirmarAdicao,
            (acquiredQuantity.length === 0 || Number(acquiredQuantity) <= 0) && styles.componenteDesabilitado,
            pressed && styles.botaoPressionado,
          ]}
        >
          <Text style={styles.textoConfirmarAdicao}>Adicionar</Text>
        </Pressable>
      </View>
    );
  };

  // ===== Animação, gesto e troca de página das categorias =====
  const animarParaPaginaCategoria = (nextPage: number) => {
    const width = categoryBoxWidthRef.current;

    if (width === 0) {
      setCategoryPage(nextPage);
      setSelectedCategory(null);
      return;
    }

    // Animated.timing interpola o deslocamento; useNativeDriver move transform sem animar layout.
    Animated.timing(categoryTrackX, {
      duration: 220,
      toValue: -nextPage * width,
      useNativeDriver: true,
    }).start(() => {
      setCategoryPage(nextPage);
      setSelectedCategory(null);
    });
  };
  // Os callbacks estáveis do PanResponder leem refs apenas quando o gesto ocorre.
  // eslint-disable-next-line react-hooks/refs
  const [categorySwipeResponder] = useState(() => PanResponder.create({
      // Só captura o gesto quando o movimento horizontal supera o vertical e o limiar escolhido.
      onMoveShouldSetPanResponder: (_, gestureState) => (
        Math.abs(gestureState.dx) > Math.abs(gestureState.dy)
        && Math.abs(gestureState.dx) > 12
      ),
      onPanResponderMove: (_, gestureState) => {
        const width = categoryBoxWidthRef.current;

        if (width > 0) {
          categoryTrackX.setValue(-categoryPageRef.current * width + gestureState.dx);
        }
      },
      onPanResponderRelease: (_, gestureState) => {
        const currentPage = categoryPageRef.current;
        const width = categoryBoxWidthRef.current;
        const pageDirection = gestureState.dx < 0 ? 1 : -1;
        const shouldChangePage = Math.abs(gestureState.dx) >= 40;
        const nextPage = shouldChangePage
          ? Math.min(Math.max(currentPage + pageDirection, 0), categoryPagesRef.current.length - 1)
          : currentPage;

        if (width === 0 || categoryPagesRef.current.length === 0) {
          return;
        }

        Animated.timing(categoryTrackX, {
          duration: 220,
          toValue: -nextPage * width,
          useNativeDriver: true,
        }).start(() => {
          if (nextPage !== currentPage) {
            setCategoryPage(nextPage);
            setSelectedCategory(null);
          }
        });
      },
    }));
  // ===== Dados derivados para listas e seletores =====
  const visibleResources = selectedCategory === null
    ? resources
    : resources.filter((resource) => resource.category === selectedCategory);
  const resourceCategoryOptions = Array.from(new Set(categoryPages.flat()));
  const activityResourceOptions = resources.filter((resource) => (
    resource.category === activityCategory
    && !selectedActivityResources.some((selectedResource) => selectedResource.name === resource.name)
  ));

  // ==================== Tela de tutoriais ====================
  if (screen !== 'home') {
    if (screen === 'tutorials') {
      return (
        <SafeAreaView style={styles.areaSegura}>
          <StatusBar style="light" />
          {/* O tutorial é longo e rolável para cobrir o fluxo completo do aplicativo. */}
          <ScrollView contentContainerStyle={[styles.containerTela, styles.containerTutorial]} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityRole="button"
              onPress={() => navigation.goBack()}
              style={({ pressed }) => [styles.botaoVoltar, pressed && styles.botaoPressionado]}
            >
              {/* ícone e texto do botão de voltar */}
              <Text style={styles.textoBotaoVoltar}>{'<'} Voltar</Text>
            </Pressable>

            <View style={styles.cabecalhoInterno}>
              {/* título e subtítulo da página de tutoriais */}
              <Text style={styles.sobretitulo}>COMO FUNCIONA</Text>
              <Text style={styles.tituloTutorial}>Do estoque ao fim</Text>
              <Text style={styles.introducaoTutorial}>
                Siga o caminho completo: organize categorias e estoque, planeje atividades e acompanhe cada construção até a coleta.
              </Text>
            </View>

            <View style={styles.fluxoTutorial}>
              {/* primeira etapa: navegação, categorias e gesto de paginação */}
              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>1</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Comece na tela inicial</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Toque em Categorias e recursos para organizar os dados, ou em Atividades para acompanhar seus planos. Nas telas internas, Voltar retorna à tela anterior e o botão de casa leva direto ao início. Role o conteúdo para cima ou para baixo; na faixa de categorias, arraste para os lados ou use as setas para mudar de página.
                  </Text>
                  {/* exemplo visual das categorias */}
                  <View style={[styles.superficie, styles.exemploCategoriaTutorial]}>
                    <Text style={styles.rotuloExemploTutorial}>CATEGORIAS</Text>
                    <View style={styles.gradeCategoriaTutorial}>
                      {['catg1', 'catg2', 'catg3', 'catg4'].map((category) => (
                        <View key={category} style={styles.etiquetaCategoriaTutorial}>
                          <Text style={styles.textoEtiquetaCategoriaTutorial}>{category}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                </View>
              </View>

              <View style={styles.conectorTutorial} />

              {/* segunda etapa: cadastro, filtragem e manutenção das categorias */}
              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>2</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Separe os dados por jogo</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Em Categorias e recursos, toque em + e use a aba Categoria para criar uma categoria por jogo. Toque numa categoria para filtrar os recursos; toque nela novamente para remover o filtro. Editar renomeia a categoria e mantém seus vínculos. Excluir uma categoria também apaga seus recursos e atividades associados.
                  </Text>
                  <Text style={[styles.descricaoEtapaTutorial, { marginTop: 8 }]}>
                    Na aba Recurso, informe nome, quantidade em estoque e categoria. Recursos com o mesmo nome em categorias diferentes têm estoques separados. Editar altera um recurso; Excluir também remove atividades que dependem dele. Limpar apaga os recursos visíveis e atividades associadas após confirmação.
                  </Text>
                  {/* exemplo de recursos com estoques independentes por categoria */}
                  <View style={[styles.superficie, styles.exemploRecursoTutorial]}>
                    {[
                      { icon: '*', name: 'Ferro / catg1', quantity: 'x99' },
                      { icon: '+', name: 'Ferro / catg2', quantity: 'x12' },
                    ].map((resource) => (
                      <View key={resource.name} style={styles.linhaRecursoTutorial}>
                        <View style={[styles.baseIconeRecurso, styles.iconeRecursoTutorial]}><Text style={styles.textoIconeRecursoTutorial}>{resource.icon}</Text></View>
                        <Text style={styles.nomeRecursoTutorial}>{resource.name}</Text>
                        <Text style={styles.quantidadeRecursoTutorial}>{resource.quantity}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </View>

              <View style={styles.conectorTutorial} />

              {/* terceira etapa: criação e ciclo da atividade */}
              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>3</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Crie uma atividade</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Em Atividades, toque em +, informe o nome, escolha uma categoria e adicione cada recurso necessário com sua quantidade. Use o X para remover um recurso antes de salvar. Defina o tempo em HH:MM:SS; deixe vazio ou use 00:00:00 para uma construção imediata. Minutos e segundos vão de 00 a 59. Salvar registra a atividade, mas ainda não desconta o estoque.
                  </Text>
                  {/* exemplo visual de progresso antes de confirmar a atividade */}
                  <View style={[styles.superficie, styles.exemploAtividadeTutorial]}>
                    <View style={styles.cabecalhoAtividadeTutorial}>
                      <View>
                        <Text style={styles.nomeAtividadeTutorial}>Construir celeiro</Text>
                        <Text style={styles.categoriaAtividadeTutorial}>catg1</Text>
                      </View>
                      <Text style={styles.situacaoAtividadeTutorial}>CONCLUIDA</Text>
                    </View>
                    <View style={styles.linhaRecursoAtividadeTutorial}>
                      <Text style={[styles.textoRecursoTutorial, styles.textoConcluidoRiscado]}>Ferro</Text>
                      <Text style={[styles.quantidadeMetaTutorial, styles.textoQuantidadeConcluida]}>12/12</Text>
                      <View style={styles.acaoAdicionarTutorial}>
                        <Text style={styles.textoAcaoAdicionarTutorial}>+</Text>
                      </View>
                    </View>
                    <View style={styles.linhaRecursoAtividadeTutorial}>
                      <Text style={[styles.textoRecursoTutorial, styles.textoConcluidoRiscado]}>Madeira</Text>
                      <Text style={[styles.quantidadeMetaTutorial, styles.textoQuantidadeConcluida]}>8/8</Text>
                      <View style={styles.acaoAdicionarTutorial}>
                        <Text style={styles.textoAcaoAdicionarTutorial}>+</Text>
                      </View>
                    </View>
                    <View style={styles.tempoConstrucaoTutorial}>
                      <Text style={styles.rotuloTempoConstrucaoTutorial}>TEMPO DE CONSTRUÇÃO</Text>
                      <Text style={styles.valorTempoConstrucaoTutorial}>00:30:00</Text>
                    </View>
                    <View style={styles.botaoConstrucaoTutorial}>
                      <Text style={styles.textoBotaoConstrucaoTutorial}>Confirmar</Text>
                    </View>
                  </View>
                  <Text style={[styles.descricaoEtapaTutorial, { marginTop: 10 }]}>
                    Abra o cartão para ver todos os recursos e o progresso estoque/necessário. Antes de iniciar a construção, toque em + nos detalhes ou na aba Recursos necessários, informe as unidades obtidas e toque em Adicionar.
                  </Text>
                </View>
              </View>

              <View style={styles.conectorTutorial} />

              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>4</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Use as duas abas de acompanhamento</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Lista de atividades abre por padrão. Os cartões mostram o estado PENDENTE, CONCLUIDA, CONSTRUINDO ou PRONTA; toque num cartão para abrir os detalhes completos. Na aba Recursos necessários, veja os totais por categoria para todas as atividades ainda não iniciadas. Atividades em construção ou prontas para coleta não entram nessa soma. O indicador mostra estoque/necessário e marca ✓ quando a quantidade já basta.
                  </Text>
                </View>
              </View>

              <View style={styles.conectorTutorial} />

              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>5</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Confirme, construa e colete</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Quando todos os recursos estiverem disponíveis, toque em Confirmar. O estoque é descontado e a construção começa; atividades com duração mostram a contagem regressiva. O app pode pedir permissão para enviar uma notificação; se ela for negada, a construção continua normalmente. Ao terminar, a atividade fica PRONTA. Toque na notificação para abrir os detalhes ou abra o cartão e toque em Coletar. Em construções imediatas, Coletar fica disponível logo após Confirmar.
                  </Text>
                </View>
              </View>

              <View style={styles.conectorTutorial} />

              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>6</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Exclua com atenção</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Para excluir uma atividade, mantenha o dedo pressionado sobre o cartão e confirme; antes de iniciar a construção, também é possível abrir os detalhes e tocar em Excluir atividade. Esse botão some depois de Confirmar, mas o toque longo no cartão continua disponível. Excluir uma atividade não devolve recursos já consumidos e cancela sua notificação pendente.
                  </Text>
                </View>
              </View>

              <View style={styles.conectorTutorial} />

              <View style={styles.linhaHorizontal}>
                <View style={styles.numeroEtapaTutorial}><Text style={styles.textoNumeroEtapaTutorial}>7</Text></View>
                <View style={styles.conteudoFlexivel}>
                  <Text style={styles.tituloEtapaTutorial}>Salve ou restaure um backup</Text>
                  <Text style={styles.descricaoEtapaTutorial}>
                    Os dados ficam salvos no dispositivo. No fim das telas Categorias e recursos e Atividades, com dados locais, Fazer backup pede confirmação e substitui o backup anterior desta instalação no Supabase. Restaurar backup substitui os dados locais após confirmação. Essas operações são manuais e exigem o Supabase configurado. O backup é vinculado a esta instalação, não sincroniza automaticamente e não pode ser recuperado em outro dispositivo.
                  </Text>
                </View>
              </View>
            </View>

            {/* lembrete final dos gestos e do efeito da confirmação */}
            <View style={styles.dicaTutorial}>
              <Text style={styles.iconeDicaTutorial}>i</Text>
              <Text style={styles.textoDicaTutorial}>Categorias: arraste na horizontal ou use as setas. Listas: role na vertical. Cartões de atividade: toque para abrir ou mantenha pressionado para excluir. Confirmar consome os recursos necessários.</Text>
            </View>
            {/* Modal de demonstração desativado nesta tela; o cadastro real fica em Atividades. */}
            <Modal
              animationType="fade"
              transparent
              visible={false}
              onRequestClose={() => fecharModalAtividade()}
            >
              {/* evita que o teclado cubra os campos em dispositivos móveis */}
              <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.espacoFlexivel}>
                <View style={styles.fundoModal}>
                  <View style={styles.modalCadastro}>
                    {/* título do modal */}
                    <Text style={styles.tituloModalCadastro}>Nova atividade</Text>
                    <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={styles.conteudoComAlturaLimitada}>
                      {/* campo para digitar o nome da atividade */}
                      <TextInput
                        accessibilityLabel="Nome da atividade, obrigatório"
                        autoFocus
                        maxLength={32}
                        onChangeText={setActivityName}
                        placeholder="Nome da atividade"
                        placeholderTextColor="#B8B4C6"
                        style={styles.campoModalCadastro}
                        value={activityName}
                      />
                      {/* seletor da categoria da atividade */}
                      <Text style={styles.rotuloCampoModal}>
                          Categoria<Text style={styles.asteriscoObrigatorio}> *</Text>
                      </Text>
                      <Pressable
                        accessibilityLabel="Categoria, obrigatório"
                        accessibilityRole="button"
                        accessibilityState={{ expanded: activityCategoryDropdownOpen }}
                        onPress={() => setActivityCategoryDropdownOpen((isOpen) => !isOpen)}
                        style={({ pressed }) => [styles.seletorRecursoModal, styles.seletorAposRotulo, pressed && styles.botaoPressionado]}
                      >
                        <Text style={styles.textoSeletorRecursoModal}>{activityCategory || 'Escolha uma categoria'}</Text>
                        <Text style={styles.setaSeletorRecursoModal}>{activityCategoryDropdownOpen ? '^' : 'v'}</Text>
                      </Pressable>
                      {/* lista de categorias aberta pelo seletor acima */}
                      {activityCategoryDropdownOpen && (
                        <View style={styles.opcoesRecursoModal}>
                          {resourceCategoryOptions.map((category) => (
                            <Pressable
                              accessibilityLabel="Categoria, obrigatório"
                              accessibilityRole="button"
                              key={category}
                              onPress={() => alterarCategoriaAtividade(category)}
                              style={({ pressed }) => [styles.opcaoRecursoModal, pressed && styles.botaoPressionado]}
                            >
                              <Text style={styles.textoOpcaoRecursoModal}>{category}</Text>
                            </Pressable>
                          ))}
                        </View>
                      )}
                      {/* seletor do recurso e quantidade necessária */}
                      <View style={styles.rotulosEntradaModalAtividade}>
                        <Text style={[styles.rotuloCampoModal, styles.rotuloSeletorRecurso]}>
                          Recurso<Text style={styles.asteriscoObrigatorio}> *</Text>
                        </Text>
                        <Text style={[styles.rotuloCampoModal, styles.rotuloQuantidadeRecurso]}>
                          Quantidade<Text style={styles.asteriscoObrigatorio}> *</Text>
                        </Text>
                      </View>
                      <View style={styles.linhaEntradaModalAtividade}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded: activityResourceDropdownOpen }}
                          onPress={() => setActivityResourceDropdownOpen((isOpen) => !isOpen)}
                          style={({ pressed }) => [styles.seletorRecursoModal, styles.seletorRecursoModalAtividade, pressed && styles.botaoPressionado]}
                        >
                          <Text style={styles.textoSeletorRecursoModal} numberOfLines={1}>{activityResourceName || 'Escolha o recurso'}</Text>
                          <Text style={styles.setaSeletorRecursoModal}>{activityResourceDropdownOpen ? '^' : 'v'}</Text>
                        </Pressable>
                        <TextInput
                          accessibilityLabel="Quantidade necessária, obrigatório"
                          keyboardType="numeric"
                          maxLength={9}
                          onChangeText={(value) => setActivityResourceQuantity(value.replace(/[^0-9]/g, ''))}
                          placeholder="Qtd."
                          placeholderTextColor="#B8B4C6"
                          style={styles.quantidadeModalAtividade}
                          value={activityResourceQuantity}
                        />
                      </View>
                      {/* recursos disponíveis dentro da categoria escolhida */}
                      {activityResourceDropdownOpen && (
                        <View style={styles.opcoesRecursoModal}>
                          <ScrollView
                            keyboardShouldPersistTaps="handled"
                            nestedScrollEnabled
                            showsVerticalScrollIndicator={false}
                            style={styles.listaOpcoesRecursoModal}
                          >
                            {activityResourceOptions.map((resource) => (
                              <Pressable
                                accessibilityRole="button"
                                key={resource.id}
                                onPress={() => {
                                  setActivityResourceName(resource.name);
                                  setActivityResourceDropdownOpen(false);
                                }}
                                style={({ pressed }) => [styles.opcaoRecursoModal, pressed && styles.botaoPressionado]}
                              >
                                <Text style={styles.textoOpcaoRecursoModal}>{resource.name}</Text>
                              </Pressable>
                            ))}
                          </ScrollView>
                          {activityResourceOptions.length === 0 && <Text style={styles.mensagemVaziaModalAtividade}>Todos os recursos desta categoria já foram adicionados.</Text>}
                        </View>
                      )}
                      {/* comando para incluir o recurso escolhido na atividade */}
                      <Pressable
                        accessibilityRole="button"
                        disabled={activityResourceName.length === 0 || activityResourceQuantity.length === 0}
                        onPress={adicionarRecursoAtividade}
                        style={({ pressed }) => [
                          styles.toolbarBotao,
                          styles.botaoAdicionarRecursoModalAtividade,
                          (activityResourceName.length === 0 || activityResourceQuantity.length === 0) && styles.toolbarBotaoDesabilitado,
                          pressed && styles.botaoPressionado,
                        ]}
                      >
                        <Text style={styles.toolbarIcone}>+</Text>
                        <Text style={styles.toolbarRotulo}>Adicionar recurso</Text>
                      </Pressable>
                      {/* resumo dos recursos adicionados; o X remove um item */}
                      {selectedActivityResources.length > 0 && (
                        <View style={styles.listaSelecionadosModalAtividade}>
                          {selectedActivityResources.map((resource) => (
                            <View key={resource.name} style={styles.linhaRecurso}>
                              <Text style={styles.nomeRecurso}>{resource.name}</Text>
                              <Text style={styles.quantidadeRecurso}>x{resource.required}</Text>
                              {/* ação para retirar este recurso da atividade */}
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Remover ${resource.name}`}
                                onPress={() => setSelectedActivityResources((currentResources) => currentResources.filter((item) => item.name !== resource.name))}
                                style={({ pressed }) => [styles.botaoIconeRecurso, pressed && styles.botaoPressionado]}
                              >
                                <Text style={styles.textoBotaoRecurso}>&#10005;</Text>
                              </Pressable>
                            </View>
                          ))}
                        </View>
                      )}
                    </ScrollView>
                    {/* ações de cancelar ou salvar o cadastro */}
                    <View style={styles.acoesModalCadastro}>
                      <Pressable accessibilityRole="button" onPress={() => fecharModalAtividade()} style={({ pressed }) => [styles.botaoModalCadastro, pressed && styles.botaoPressionado]}>
                        <Text style={styles.textoBotaoModal}>Cancelar</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={activityName.trim().length === 0 || activityCategory.length === 0 || selectedActivityResources.length === 0 || Number(minutosConstrucao) > 59 || Number(segundosConstrucao) > 59}
                        onPress={salvarAtividade}
                        style={({ pressed }) => [
                          styles.botaoModalCadastro,
                          (activityName.trim().length === 0 || activityCategory.length === 0 || selectedActivityResources.length === 0 || Number(minutosConstrucao) > 59 || Number(segundosConstrucao) > 59) && styles.toolbarBotaoDesabilitado,
                          pressed && styles.botaoPressionado,
                        ]}
                      >
                        <Text style={styles.textoBotaoModal}>Salvar</Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              </KeyboardAvoidingView>
            </Modal>
          </ScrollView>
          {/* botão flutuante para voltar à tela inicial */}
          <BotaoFlutuanteInicio navigation={navigation} />
        </SafeAreaView>
      );
    }

    // ==================== Tela de atividades ====================
    if (screen === 'tracking') {
      return (
        <SafeAreaView style={styles.areaSegura}>
          <StatusBar style="light" />
          <View style={styles.cabecalhoFixadoAtividades}>
            <Pressable
              accessibilityRole="button"
              onPress={() => navigation.goBack()}
              style={({ pressed }) => [styles.botaoVoltar, pressed && styles.botaoPressionado]}
            >
              {/* ícone e texto do botão de voltar */}
              <Text style={styles.textoBotaoVoltar}>{'<'} Voltar</Text>
            </Pressable>

            {/* título e contador da página de atividades */}
            <View style={styles.cabecalhoAtividades}>
              <View>
                <Text style={styles.sobretitulo}>ACOMPANHAR</Text>
                <Text style={styles.tituloAtividades}>Atividades</Text>
              </View>
              <Text style={styles.contadorAtividades}>
                {abaAtividades === 'atividades'
                  ? `${activities.length} atividades`
                  : `${linhasRecursosNecessarios.filter((linha) => linha.tipo === 'recurso').length} recursos`}
              </Text>
            </View>

            <View style={styles.abasAtividades}>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{selected: abaAtividades === 'atividades'}}
                onPress={() => setAbaAtividades('atividades')}
                style={({ pressed }) => [
                  styles.botaoAbaAtividades,
                  abaAtividades === 'atividades' && styles.botaoAbaAtividadesSelecionado,
                  pressed && styles.botaoPressionado,
                ]}
              >
                <Text style={[
                  styles.textoAbaAtividades,
                  abaAtividades === 'atividades' && styles.textoAbaAtividadesSelecionado,
                ]}>Lista de atividades</Text>
              </Pressable>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{selected: abaAtividades === 'recursos'}}
                onPress={() => setAbaAtividades('recursos')}
                style={({ pressed }) => [
                  styles.botaoAbaAtividades,
                  abaAtividades === 'recursos' && styles.botaoAbaAtividadesSelecionado,
                  pressed && styles.botaoPressionado,
                ]}
              >
                <Text style={[
                  styles.textoAbaAtividades,
                  abaAtividades === 'recursos' && styles.textoAbaAtividadesSelecionado,
                ]}>Recursos necessários</Text>
              </Pressable>
            </View>
          </View>

          {abaAtividades === 'atividades' ? (
            <FlatList
              data={activities}
              style={styles.listaVirtualizadaAtividades}
              keyExtractor={(activity) => activity.id}
              ListEmptyComponent={<Text style={styles.atividadesVazio}>Nenhuma atividade cadastrada.</Text>}
              ListFooterComponent={<BotaoBackupSupabase data={{categoryPages, resources, activities}} onRestore={aplicarBackupRestaurado} />}
              contentContainerStyle={styles.listaAtividades}
              showsVerticalScrollIndicator={false}
              renderItem={({item: activity}) => {
                const activityResources = activity.resources.map((activityResource) => {
                  return {
                    ...activityResource,
                    current: obterQuantidadeRecursoDisponivel(activity.category, activityResource.name),
                  };
                });
                const completedCount = activityResources.filter((resource) => resource.current >= resource.required).length;
                const atividadeConcluida = completedCount === activityResources.length;
                const estaConstruindo = activity.terminaConstrucaoEm !== undefined && activity.terminaConstrucaoEm > horarioAtual;
                const prontaParaColeta = activity.terminaConstrucaoEm !== undefined && !estaConstruindo;
                const segundosRestantesConstrucao = activity.terminaConstrucaoEm === undefined
                  ? 0
                  : Math.ceil((activity.terminaConstrucaoEm - horarioAtual) / 1000);
                const rotuloStatus = estaConstruindo
                  ? 'CONSTRUINDO'
                  : prontaParaColeta
                    ? 'PRONTA'
                    : atividadeConcluida ? 'CONCLUIDA' : 'PENDENTE';
                const hiddenResourceCount = Math.max(activityResources.length - 3, 0);

                return (
                  // Cartão: nome, categoria, status e quantidades são exibidos abaixo.
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Abrir atividade ${activity.name}`}
                    accessibilityHint="Mantenha pressionado para excluir esta atividade."
                    onPress={() => setActivityDetails(activity)}
                    onLongPress={() => confirmarExclusaoAtividade(activity)}
                    style={({ pressed }) => [styles.superficie, styles.cartaoAtividade, pressed && styles.cartaoAtividadePressionado]}
                  >
                    <View style={styles.cabecalhoCartaoAtividade}>
                      <View>
                        {/* nome e categoria da atividade */}
                        <Text style={styles.nomeAtividade}>{activity.name}</Text>
                        <Text style={styles.categoriaAtividade}>{activity.category}</Text>
                        <Text style={styles.tempoConstrucaoAtividade}>
                          Tempo: {formatarDuracao(activity.tempoConstrucaoSegundos ?? 0)}
                        </Text>
                      </View>
                      <View style={[
                        styles.situacaoAtividade,
                        estaConstruindo ? styles.situacaoAtividadeConstruindo : prontaParaColeta || atividadeConcluida
                          ? styles.situacaoAtividadeConcluida
                          : styles.situacaoAtividadePendente,
                      ]}>
                        <Text style={[
                          styles.textoSituacaoAtividade,
                          estaConstruindo ? styles.textoSituacaoConstruindo : prontaParaColeta || atividadeConcluida
                            ? styles.textoSituacaoConcluida
                            : styles.textoSituacaoPendente,
                        ]}>
                          {rotuloStatus}
                        </Text>
                      </View>
                    </View>
                    {estaConstruindo && (
                      <Text style={styles.contadorConstrucao}>
                        Tempo restante: {formatarDuracao(segundosRestantesConstrucao)}
                      </Text>
                    )}

                    <View style={styles.listaRecursosAtividade}>
                      {/* até três recursos aparecem no cartão; os demais são resumidos abaixo */}
                      {activityResources.slice(0, 3).map((resource) => {
                        const isComplete = resource.current >= resource.required;

                        return (
                          <View
                            key={resource.name}
                            style={styles.linhaRecursoAtividade}
                          >
                            <View style={[styles.caixaRecursoAtividade, isComplete && styles.caixaRecursoAtividadeCompleta]}>
                              {isComplete && <Text style={styles.marcaRecursoAtividade}>✓</Text>}
                            </View>
                            <Text style={[styles.nomeRecursoAtividade, isComplete && styles.textoConcluidoRiscado]}>
                              {resource.name}
                            </Text>
                            {/* quantidade atual do estoque sobre a quantidade necessária */}
                            <Text style={[styles.quantidadeRecursoAtividade, isComplete && styles.textoQuantidadeConcluida]}>
                              {resource.current}/{resource.required}
                            </Text>
                          </View>
                        );
                      })}
                      {/* resumo dos recursos além dos três mostrados no cartão */}
                      {hiddenResourceCount > 0 && (
                        <Text style={styles.maisRecursosAtividade}>+ {hiddenResourceCount} recurso{hiddenResourceCount > 1 ? 's' : ''}</Text>
                      )}
                    </View>
                  </Pressable>
                );
              }}
            />
          ) : (
            <FlatList
              data={linhasRecursosNecessarios}
              style={styles.listaVirtualizadaAtividades}
              keyExtractor={(linha) => linha.key}
              ListEmptyComponent={<Text style={styles.atividadesVazio}>Nenhum recurso pendente.</Text>}
              ListFooterComponent={<BotaoBackupSupabase data={{categoryPages, resources, activities}} onRestore={aplicarBackupRestaurado} />}
              extraData={{resources, expandedInventoryResourceId, acquiredQuantity}}
              contentContainerStyle={[styles.listaAtividades, styles.listaRecursosNecessarios]}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              renderItem={({item: linha}) => {
                if (linha.tipo === 'categoria') {
                  return <Text style={styles.categoriaRecursosNecessarios}>{linha.categoria}</Text>;
                }

                const inventoryResource = resources.find((resource) => (
                  resource.category === linha.categoria && resource.name === linha.nome
                ));
                const quantidadeDisponivel = obterQuantidadeRecursoDisponivel(linha.categoria, linha.nome);
                const recursoCompleto = quantidadeDisponivel >= linha.quantidade;

                return (
                  <View>
                    <View style={styles.linhaRecursoNecessario}>
                      <View style={[
                        styles.caixaRecursoAtividade,
                        recursoCompleto && styles.caixaRecursoAtividadeCompleta,
                      ]}>
                        {recursoCompleto && <Text style={styles.marcaRecursoAtividade}>✓</Text>}
                      </View>
                      <Text style={[
                        styles.nomeRecursoAtividade,
                        recursoCompleto && styles.textoConcluidoRiscado,
                      ]}>{linha.nome}</Text>
                      <Text style={[
                        styles.quantidadeRecursoAtividade,
                        recursoCompleto && styles.textoQuantidadeConcluida,
                      ]}>{quantidadeDisponivel}/{linha.quantidade}</Text>
                      <Pressable
                        accessibilityLabel={`Adicionar unidades de ${linha.nome}`}
                        accessibilityRole="button"
                        disabled={inventoryResource === undefined}
                        onPress={() => {
                          if (inventoryResource !== undefined) {
                            alternarFormularioAdicaoEstoque(inventoryResource.id);
                          }
                        }}
                        style={({pressed}) => [
                          styles.botaoAdicionarRecursoDetalhe,
                          styles.botaoAdicionarRecursoLista,
                          inventoryResource === undefined && styles.componenteDesabilitado,
                          pressed && styles.botaoPressionado,
                        ]}
                      >
                        <Text style={styles.iconeAdicionarRecursoDetalhe}>+</Text>
                      </Pressable>
                    </View>
                    {renderFormularioAdicaoEstoque(linha.categoria, linha.nome, inventoryResource?.id)}
                  </View>
                );
              }}
            />
          )}
            {/* ===== Modal de criação: título, placeholders e rótulos dos botões editáveis abaixo ===== */}
            {/* Modal renderiza acima da tela; onRequestClose recebe o botão Voltar do Android. */}
            <Modal
              animationType="fade"
              transparent
              visible={activityModalVisible}
              onRequestClose={() => fecharModalAtividade()}
            >
              {/* KeyboardAvoidingView ajusta o conteúdo quando o teclado virtual aparece. */}
              <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.espacoFlexivel}>
                <View style={styles.fundoModal}>
                  <Pressable
                    accessibilityLabel="Cancelar criação da atividade"
                    accessibilityRole="button"
                    onPress={() => fecharModalAtividade()}
                    style={StyleSheet.absoluteFill}
                  />
                  <View style={styles.modalCadastro}>
                    {/* título do modal de criação */}
                    <Text style={styles.tituloModalCadastro}>Nova atividade</Text>
                    <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={styles.conteudoComAlturaLimitada}>
                      {/* campo de nome: placeholder e limite de caracteres */}
                      <Text style={styles.rotuloCampoModal}>
                        Nome da atividade<Text style={styles.asteriscoObrigatorio}> *</Text>
                      </Text>
                      <TextInput accessibilityLabel="Nome da atividade, obrigatório" autoFocus maxLength={32} onChangeText={setActivityName} placeholder="Nome da atividade" placeholderTextColor="#B8B4C6" style={styles.campoModalCadastro} value={activityName} />
                      {/* seletor de categoria e opções disponíveis */}
                      <Text style={styles.rotuloCampoModal}>
                      Categoria<Text style={styles.asteriscoObrigatorio}> *</Text>
                      </Text>
                      <Pressable accessibilityLabel="Categoria, obrigatório" accessibilityRole="button" accessibilityState={{ expanded: activityCategoryDropdownOpen }} onPress={() => setActivityCategoryDropdownOpen((isOpen) => !isOpen)} style={({ pressed }) => [styles.seletorRecursoModal, styles.seletorAposRotulo, pressed && styles.botaoPressionado]}>
                        <Text style={styles.textoSeletorRecursoModal}>{activityCategory || 'Escolha uma categoria'}</Text>
                        <Text style={styles.setaSeletorRecursoModal}>{activityCategoryDropdownOpen ? '^' : 'v'}</Text>
                      </Pressable>
                      {activityCategoryDropdownOpen && (
                        <View style={styles.opcoesRecursoModal}>
                          {resourceCategoryOptions.map((category) => (
                            <Pressable accessibilityRole="button" key={category} onPress={() => alterarCategoriaAtividade(category)} style={({ pressed }) => [styles.opcaoRecursoModal, pressed && styles.botaoPressionado]}>
                              <Text style={styles.textoOpcaoRecursoModal}>{category}</Text>
                            </Pressable>
                          ))}
                        </View>
                      )}
                      {/* seletor de recurso e campo da quantidade necessária */}
                      <View style={styles.rotulosEntradaModalAtividade}>
                        <Text style={[styles.rotuloCampoModal, styles.rotuloSeletorRecurso]}>
                          Recurso<Text style={styles.asteriscoObrigatorio}> *</Text>
                        </Text>
                        <Text style={[styles.rotuloCampoModal, styles.rotuloQuantidadeRecurso]}>
                          Quantidade<Text style={styles.asteriscoObrigatorio}> *</Text>
                        </Text>
                      </View>
                      <View style={styles.linhaEntradaModalAtividade}>
                        <Pressable accessibilityLabel="Recurso, obrigatório" accessibilityRole="button" accessibilityState={{ expanded: activityResourceDropdownOpen }} onPress={() => setActivityResourceDropdownOpen((isOpen) => !isOpen)} style={({ pressed }) => [styles.seletorRecursoModal, styles.seletorRecursoModalAtividade, pressed && styles.botaoPressionado]}>
                          <Text style={styles.textoSeletorRecursoModal} numberOfLines={1}>{activityResourceName || 'Escolha o recurso'}</Text>
                          <Text style={styles.setaSeletorRecursoModal}>{activityResourceDropdownOpen ? '^' : 'v'}</Text>
                        </Pressable>
                        {/* teclado, placeholder e limite da quantidade necessária */}
                        <TextInput accessibilityLabel="Quantidade necessária, obrigatório" keyboardType="numeric" maxLength={9} onChangeText={(value) => setActivityResourceQuantity(value.replace(/[^0-9]/g, ''))} placeholder="Qtd." placeholderTextColor="#B8B4C6" style={styles.quantidadeModalAtividade} value={activityResourceQuantity} />
                      </View>
                      {activityResourceDropdownOpen && (
                        <View style={styles.opcoesRecursoModal}>
                          <ScrollView
                            keyboardShouldPersistTaps="handled"
                            nestedScrollEnabled
                            showsVerticalScrollIndicator={false}
                            style={styles.listaOpcoesRecursoModal}
                          >
                            {activityResourceOptions.map((resource) => (
                              <Pressable
                                accessibilityRole="button"
                                key={resource.id}
                                onPress={() => {
                                  setActivityResourceName(resource.name);
                                  setActivityResourceDropdownOpen(false);
                                }}
                                style={({ pressed }) => [styles.opcaoRecursoModal, pressed && styles.botaoPressionado]}
                              >
                                <Text style={styles.textoOpcaoRecursoModal}>{resource.name}</Text>
                              </Pressable>
                            ))}
                          </ScrollView>
                          {activityResourceOptions.length === 0 && <Text style={styles.mensagemVaziaModalAtividade}>Todos os recursos desta categoria já foram adicionados.</Text>}
                        </View>
                      )}
                      {/* símbolo e texto do botão que inclui o recurso selecionado */}
                      <Pressable accessibilityRole="button" disabled={activityResourceName.length === 0 || activityResourceQuantity.length === 0} onPress={adicionarRecursoAtividade} style={({ pressed }) => [styles.toolbarBotao, styles.botaoAdicionarRecursoModalAtividade, (activityResourceName.length === 0 || activityResourceQuantity.length === 0) && styles.toolbarBotaoDesabilitado, pressed && styles.botaoPressionado]}>
                        <Text style={styles.toolbarIcone}>+</Text>
                        <Text style={styles.toolbarRotulo}>Adicionar recurso</Text>
                      </Pressable>
                      {/* recursos já incluídos na atividade; o ícone remove o item */}
                      {selectedActivityResources.length > 0 && (
                        <View style={styles.listaSelecionadosModalAtividade}>
                          {selectedActivityResources.map((resource) => (
                            <View key={resource.name} style={styles.linhaRecurso}>
                              <Text style={styles.nomeRecurso}>{resource.name}</Text>
                              <Text style={styles.quantidadeRecurso}>x{resource.required}</Text>
                              <Pressable accessibilityRole="button" accessibilityLabel={`Remover ${resource.name}`} onPress={() => setSelectedActivityResources((currentResources) => currentResources.filter((item) => item.name !== resource.name))} style={({ pressed }) => [styles.botaoIconeRecurso, pressed && styles.botaoPressionado]}>
                                <Text style={styles.textoBotaoRecurso}>&#10005;</Text>
                              </Pressable>
                            </View>
                          ))}
                        </View>
                      )}
                      {/* Tempo opcional: campos vazios são interpretados como construção instantânea. */}
                      <Text style={styles.rotuloTempoConstrucao}>Tempo de construção (HH:MM:SS)</Text>
                      <Text style={styles.ajudaTempoConstrucao}>
                        Deixe vazio ou use 00:00:00 para construção instantânea.
                      </Text>
                      <View style={styles.entradaTempoConstrucao}>
                        <TextInput
                          accessibilityLabel="Horas de construção, opcional"
                          keyboardType="number-pad"
                          maxLength={2}
                          onChangeText={(valor) => setHorasConstrucao(valor.replace(/[^0-9]/g, '').slice(0, 2))}
                          placeholder="HH"
                          placeholderTextColor="#817B91"
                          selectTextOnFocus
                          style={styles.campoTempoConstrucao}
                          value={horasConstrucao}
                        />
                        <Text style={styles.separadorTempoConstrucao}>:</Text>
                        <TextInput
                          accessibilityLabel="Minutos de construção, opcional"
                          keyboardType="number-pad"
                          maxLength={2}
                          onChangeText={(valor) => setMinutosConstrucao(valor.replace(/[^0-9]/g, '').slice(0, 2))}
                          placeholder="MM"
                          placeholderTextColor="#817B91"
                          selectTextOnFocus
                          style={styles.campoTempoConstrucao}
                          value={minutosConstrucao}
                        />
                        <Text style={styles.separadorTempoConstrucao}>:</Text>
                        <TextInput
                          accessibilityLabel="Segundos de construção, opcional"
                          keyboardType="number-pad"
                          maxLength={2}
                          onChangeText={(valor) => setSegundosConstrucao(valor.replace(/[^0-9]/g, '').slice(0, 2))}
                          placeholder="SS"
                          placeholderTextColor="#817B91"
                          selectTextOnFocus
                          style={styles.campoTempoConstrucao}
                          value={segundosConstrucao}
                        />
                      </View>
                      {(Number(minutosConstrucao) > 59 || Number(segundosConstrucao) > 59) && (
                        <Text style={styles.avisoTempoConstrucao}>Minutos e segundos devem ficar entre 00 e 59.</Text>
                      )}
                    </ScrollView>
                    {/* ações para cancelar ou salvar a atividade */}
                    <View style={styles.acoesModalCadastro}>
                      <Pressable accessibilityRole="button" onPress={() => fecharModalAtividade()} style={({ pressed }) => [styles.botaoModalCadastro, pressed && styles.botaoPressionado]}>
                        <Text style={styles.textoBotaoModal}>Cancelar</Text>
                      </Pressable>
                      <Pressable accessibilityRole="button" disabled={activityName.trim().length === 0 || activityCategory.length === 0 || selectedActivityResources.length === 0 || Number(minutosConstrucao) > 59 || Number(segundosConstrucao) > 59} onPress={salvarAtividade} style={({ pressed }) => [styles.botaoModalCadastro, (activityName.trim().length === 0 || activityCategory.length === 0 || selectedActivityResources.length === 0 || Number(minutosConstrucao) > 59 || Number(segundosConstrucao) > 59) && styles.toolbarBotaoDesabilitado, pressed && styles.botaoPressionado]}>
                        <Text style={styles.textoBotaoModal}>Salvar</Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              </KeyboardAvoidingView>
            </Modal>
            {/* ===== Modal de detalhe das atividades ===== */}
            {/* Modal de tela cheia; o fechamento também responde ao botão Voltar do Android. */}
            <Modal
              animationType="slide"
              visible={activityDetails !== null}
              onRequestClose={fecharDetalhesAtividade}
            >
              {/* Ajusta a área útil conforme o teclado e respeita diferenças de plataforma. */}
              <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={styles.espacoFlexivel}
              >
                <SafeAreaView style={styles.modalDetalheAtividade}>
                  {activityDetails !== null && (
                    <>
                      {activityDetails.terminaConstrucaoEm === undefined && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Excluir atividade ${activityDetails.name}`}
                          onPress={() => confirmarExclusaoAtividade(activityDetails)}
                          style={({pressed}) => [
                            styles.botaoExcluirAtividadeDetalhe,
                            pressed && styles.botaoPressionado,
                          ]}
                        >
                          <Text style={styles.textoBotaoExcluirAtividadeDetalhe}>Excluir atividade</Text>
                        </Pressable>
                      )}
                      {/* nome, categoria e botão de fechar o detalhe */}
                      <View style={styles.cabecalhoModalDetalheAtividade}>
                        <View style={styles.conteudoFlexivel}>
                          <Text style={styles.tituloDetalheAtividade}>{activityDetails.name}</Text>
                          <Text style={styles.categoriaDetalheAtividade}>{activityDetails.category}</Text>
                        </View>
                        <Pressable
                          accessibilityLabel="Fechar atividade"
                          accessibilityRole="button"
                          onPress={fecharDetalhesAtividade}
                          style={({ pressed }) => [styles.botaoFecharDetalheAtividade, pressed && styles.botaoPressionado]}
                        >
                          <Text style={styles.textoBotaoFecharDetalheAtividade}>&#10005;</Text>
                        </Pressable>
                      </View>
                      {/* lista virtualizada dos recursos; cada linha permite somar unidades ao estoque */}
                      <FlatList
                        data={activityDetails.resources}
                        extraData={{ resources, expandedInventoryResourceId, acquiredQuantity }}
                        initialNumToRender={10}
                        keyboardShouldPersistTaps="handled"
                        keyExtractor={(item) => item.name}
                        maxToRenderPerBatch={10}
                        showsVerticalScrollIndicator={false}
                        windowSize={7}
                        contentContainerStyle={styles.listaDetalheAtividade}
                        style={styles.espacoFlexivel}
                        renderItem={({ item }) => {
                          // Procura pelo nome e categoria para não misturar recursos homônimos de jogos diferentes.
                          const inventoryResource = resources.find((resource) => (
                            resource.category === activityDetails.category
                            && resource.name === item.name
                          ));
                          const availableQuantity = obterQuantidadeRecursoDisponivel(activityDetails.category, item.name);
                          // O progresso compara o estoque atual com a meta salva na atividade.
                          const isComplete = availableQuantity >= item.required;

                          return (
                            <View style={styles.linhaDetalheAtividade}>
                              <View style={styles.cabecalhoLinhaDetalheAtividade}>
                                <View style={styles.informacoesRecursoDetalheAtividade}>
                                  <Text style={styles.nomeRecursoDetalheAtividade}>{item.name}</Text>
                                  {/* formato: quantidade disponível / quantidade necessária */}
                                  <Text style={[styles.quantidadeRecursoDetalheAtividade, isComplete && styles.textoQuantidadeConcluida]}>
                                    {availableQuantity}/{item.required}
                                  </Text>
                                </View>
                                {/* botão + abre o campo para informar unidades recém-adquiridas */}
                                <Pressable
                                  accessibilityLabel={`Adicionar unidades de ${item.name}`}
                                  accessibilityRole="button"
                                  disabled={inventoryResource === undefined || activityDetails.terminaConstrucaoEm !== undefined}
                                  onPress={() => {
                                    if (inventoryResource === undefined) {
                                      return;
                                    }

                                    alternarFormularioAdicaoEstoque(inventoryResource.id);
                                  }}
                                  style={({ pressed }) => [
                                    styles.botaoAdicionarRecursoDetalhe,
                                    (inventoryResource === undefined || activityDetails.terminaConstrucaoEm !== undefined) && styles.componenteDesabilitado,
                                    pressed && styles.botaoPressionado,
                                  ]}
                                >
                                  <Text style={styles.iconeAdicionarRecursoDetalhe}>+</Text>
                                </Pressable>
                              </View>
                              {renderFormularioAdicaoEstoque(activityDetails.category, item.name, inventoryResource?.id)}
                            </View>
                          );
                        }}
                      />
                      <View style={styles.rodapeDetalheAtividade}>
                        {activityDetails.terminaConstrucaoEm === undefined ? (
                          detalhesAtividadeConcluidos ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={iniciarConstrucaoAtividade}
                              style={({ pressed }) => [styles.botaoAcaoConstrucao, pressed && styles.botaoPressionado]}
                            >
                              <Text style={styles.textoBotaoAcaoConstrucao}>Confirmar</Text>
                            </Pressable>
                          ) : (
                            <Text style={styles.avisoDetalheAtividade}>
                              Reúna os recursos necessários para confirmar esta atividade.
                            </Text>
                          )
                        ) : activityDetails.terminaConstrucaoEm > horarioAtual ? (
                          <View style={styles.estadoConstrucao}>
                            <Text style={styles.rotuloEstadoConstrucao}>CONSTRUINDO</Text>
                            <Text style={styles.tempoRestanteConstrucao}>
                              {formatarDuracao(Math.ceil((activityDetails.terminaConstrucaoEm - horarioAtual) / 1000))}
                            </Text>
                          </View>
                        ) : (
                          <Pressable
                            accessibilityRole="button"
                            onPress={coletarAtividade}
                            style={({ pressed }) => [styles.botaoAcaoConstrucao, pressed && styles.botaoPressionado]}
                          >
                            <Text style={styles.textoBotaoAcaoConstrucao}>Coletar</Text>
                          </Pressable>
                        )}
                      </View>
                    </>
                  )}
                </SafeAreaView>
              </KeyboardAvoidingView>
            </Modal>
          {/* Feedback de criação ou cancelamento da atividade. */}
          {feedback !== null && (
            <View style={[styles.popupFeedback, feedback.tipo === 'sucesso' ? styles.popupFeedbackSucesso : styles.popupFeedbackCancelado]}>
              <Text style={styles.textoPopupFeedback}>{feedback.mensagem}</Text>
            </View>
          )}
          <BotaoFlutuanteInicio navigation={navigation} />
          <BotaoFlutuanteAdicionar onPress={abrirModalAtividade} />
        </SafeAreaView>
      );
    }

    // ==================== Tela de categorias e recursos ====================
    if (screen === 'setup') {
      return (
        <SafeAreaView style={styles.areaSegura}>
          <StatusBar style="light" />
          <ScrollView contentContainerStyle={[styles.containerTela, styles.containerComRodape]} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityRole="button"
              onPress={() => navigation.goBack()}
              style={({ pressed }) => [styles.botaoVoltar, pressed && styles.botaoPressionado]}
            >
              {/* icone e texto do botão de voltar */}
              <Text style={styles.textoBotaoVoltar}>{'<'} Voltar</Text>
            </Pressable>

            <View style={styles.cabecalhoInterno}>
              {/* titulo e subtitulo da pagina de recursos/categorias */}
              <Text style={styles.sobretitulo}>ORGANIZAR JOGO</Text>
              <Text style={styles.tituloOrganizacao}>Categorias e recursos</Text>
            </View>

            {/* cabeçalho da seção Categorias */}
            <View style={styles.cabecalhoSecao}>
              <View>
                {/* titulo e dica da seção Categorias */}
                <Text style={styles.categoriaTitulo}>Categorias</Text>
                <Text style={styles.categoriaDica}>Selecione uma categoria para gerenciar</Text>
              </View>
              <Text style={styles.rotuloPagina}>
                {categoryPages.length === 0 ? '0 / 0' : `${categoryPage + 1} / ${categoryPages.length}`}
              </Text>
            </View>

            {/* Grade e paginação das categorias cadastradas. */}
            <View style={[styles.superficie, styles.conteudoRecortado]}>
              <View
                {...categorySwipeResponder.panHandlers}
                onLayout={(event) => {
                  const width = event.nativeEvent.layout.width;
                  setCategoryBoxWidth(width);
                  categoryTrackX.setValue(-categoryPageRef.current * width);
                }}
                style={styles.conteudoRecortado}
              >
                <Animated.View style={[styles.linhaHorizontal, { transform: [{ translateX: categoryTrackX }] }]}>
                  {categoryPages.length === 0 && (
                    <View style={[styles.paginaCategoria, { width: categoryBoxWidth || '100%' }]}>
                      {/* texto caso o box esteja vazio. */}
                      <Text style={styles.atividadesVazio}>Nenhuma categoria cadastrada.</Text>
                    </View>
                  )}
                  {categoryPages.map((categories, pageIndex) => (
                    <View key={`category-page-${pageIndex}`} style={[styles.paginaCategoria, { width: categoryBoxWidth || '100%' }]}>
                      <View style={styles.gradeCategoria}>
                        {categories.map((category) => {
                          const isSelected = selectedCategory === category;

                          return (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityState={{ selected: isSelected }}
                              key={category}
                              onPress={() => setSelectedCategory(isSelected ? null : category)}
                              style={({ pressed }) => [
                                styles.itemCategoria,
                                isSelected && styles.componenteSelecionado,
                                pressed && styles.itemCategoriaPressionado,
                              ]}
                            >
                              <Text style={[styles.textoItemCategoria, isSelected && styles.textoItemCategoriaSelecionado]}>
                                {category}
                              </Text>
                              <View style={[styles.seletorCategoria, isSelected && styles.seletorCategoriaSelecionado]}>
                                {isSelected && <View style={styles.pontoSeletorCategoria} />}
                              </View>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  ))}
                </Animated.View>
              </View>

              <View style={styles.toolbarCategoria}>
                {/* Ícones e rótulos das ações da categoria podem ser trocados sem alterar seus onPress. */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: selectedCategory === null }}
                  disabled={selectedCategory === null}
                  onPress={() => abrirModalCategoria('edit')}
                  style={({ pressed }) => [
                    styles.toolbarBotao,
                    styles.botaoToolbarCategoria,
                    selectedCategory === null && styles.toolbarBotaoDesabilitado,
                    pressed && styles.botaoPressionado,
                  ]}
                >
                  {/* icone e texto do botão de editar das categorias */}
                  <Text style={styles.toolbarIcone}>&#x270E;</Text>
                  <Text style={styles.toolbarRotulo}>Editar</Text>
                </Pressable>
                {/* exclusão da categoria selecionada e dos dados associados */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Excluir categoria selecionada"
                  accessibilityState={{ disabled: selectedCategory === null }}
                  disabled={selectedCategory === null}
                  onPress={excluirCategoria}
                  style={({ pressed }) => [
                    styles.toolbarBotao,
                    styles.botaoToolbarCategoria,
                    selectedCategory === null && styles.toolbarBotaoDesabilitado,
                    pressed && styles.botaoPressionado,
                  ]}
                >
                  {/* icone e texto do botão de excluir das categorias */}
                  <Text style={styles.toolbarIcone}>&#10005;</Text>
                  <Text style={styles.toolbarRotulo}>Excluir</Text>
                </Pressable>
                {/* divisor visual entre ações de categoria e paginação */}
                <View style={styles.toolbarDivisor} />
                {/* botão página anterior*/}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Pagina anterior"
                  accessibilityState={{ disabled: categoryPage === 0 }}
                  disabled={categoryPage === 0}
                  onPress={() => animarParaPaginaCategoria(Math.max(categoryPage - 1, 0))}
                  style={({ pressed }) => [
                    styles.botaoPagina,
                    categoryPage === 0 && styles.toolbarBotaoDesabilitado,
                    pressed && styles.botaoPressionado,
                  ]}
                >
                    {/* texto da seta de paginação */}
                    <Text style={styles.setaPagina}>{'\u2190'}</Text>
                </Pressable>
                {/* botão próxima página */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Proxima pagina"
                  accessibilityState={{ disabled: categoryPages.length === 0 || categoryPage === categoryPages.length - 1 }}
                  disabled={categoryPages.length === 0 || categoryPage === categoryPages.length - 1}
                  onPress={() => animarParaPaginaCategoria(Math.min(categoryPage + 1, categoryPages.length - 1))}
                  style={({ pressed }) => [
                    styles.botaoPagina,
                    (categoryPages.length === 0 || categoryPage === categoryPages.length - 1) && styles.toolbarBotaoDesabilitado,
                    pressed && styles.botaoPressionado,
                  ]}
                >
                  {/* texto da seta de paginação */}
                  <Text style={styles.setaPagina}>{'\u2192'}</Text>
                </Pressable>
              </View>
            </View>

            {/* Cabeçalho, dica e contador da seção Recursos. */}
            <View style={[styles.cabecalhoSecao, styles.cabecalhoSecaoEspacado]}>
              <View>
                <Text style={styles.categoriaTitulo}>Recursos</Text>
                <Text style={styles.categoriaDica}>
                  {selectedCategory === null ? 'Todos os recursos' : `Recursos de ${selectedCategory}`}
                </Text>
              </View>
              <Text style={styles.rotuloPagina}>{visibleResources.length} itens</Text>
            </View>

            {/* Lista de recursos: ícone, nome, quantidade e ações. */}
            <View style={[styles.superficie, styles.conteudoRecortado]}>
              <View style={styles.toolbarRecurso}>
                <View style={styles.acaoToolbarRecurso}>
                  {/* limpar remove os recursos visíveis e atividades que dependem deles */}
                  <Pressable
                    accessibilityRole="button"
                    onPress={limparListaRecursos}
                    style={({ pressed }) => [styles.botaoAcaoRecurso, pressed && styles.botaoPressionado]}
                  >
                    {/* texto e ícone do botão de limpar recursos*/}
                    <Text style={styles.toolbarIcone}>&#10005;</Text>
                    <Text style={styles.toolbarRotulo}>Limpar</Text>
                  </Pressable>
                </View>
              </View>

              {/* Conteúdo da lista de recursos. */}
              <ScrollView
                accessibilityLabel="Lista de recursos"
                nestedScrollEnabled
                showsVerticalScrollIndicator
                style={styles.conteudoComAlturaLimitada}
              >
                {visibleResources.length === 0 && (
                  <Text style={styles.atividadesVazio}>
                    {/* Texto exibido quando não há recursos visíveis. */}
                    {resources.length === 0 ? 'Nenhum recurso cadastrado.' : 'Nenhum recurso nesta categoria.'}
                  </Text>
                )}
                {visibleResources.map((resource) => (
                  <View key={resource.id} style={styles.linhaRecurso}>
                    <View style={styles.identidadeRecurso}>
                      <View style={[styles.baseIconeRecurso, styles.iconeRecurso]}>
                        <Text style={styles.textoIconeRecurso}>{resource.icon}</Text>
                      </View>
                      <Text style={styles.nomeRecurso}>{resource.name}</Text>
                    </View>
                    <Text style={styles.quantidadeRecurso}>{resource.quantity}</Text>
                    <View style={styles.acoesLinhaRecurso}>
                      {/* Botões de editar e excluir. */}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Editar ${resource.name}`}
                        onPress={() => abrirModalRecurso('edit', resource)}
                        style={({ pressed }) => [styles.botaoIconeRecurso, pressed && styles.botaoPressionado]}
                      >
                        <Text style={styles.textoBotaoRecurso}>&#x270E;</Text>
                      </Pressable>
                      {/* Excluir o recurso também exclui atividades que o utilizam. */}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Excluir ${resource.name}`}
                        onPress={() => excluirRecurso(resource)}
                        style={({ pressed }) => [styles.botaoIconeRecurso, pressed && styles.botaoPressionado]}
                      >
                        <Text style={styles.textoBotaoRecurso}>&#10005;</Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
              </ScrollView>
            </View>

            {/* ===== Modal único: textos dos campos, título, abas e ações ===== */}
            <Modal
              animationType="fade"
              transparent
              visible={entryModalVisible}
              onRequestClose={() => (entryModalTab === 'category' ? fecharModalCategoria() : fecharModalRecurso())}
            >
              <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={styles.espacoFlexivel}
              >
                <View style={styles.fundoModal}>
                  <Pressable
                    accessibilityLabel="Cancelar cadastro"
                    accessibilityRole="button"
                    onPress={() => (entryModalTab === 'category' ? fecharModalCategoria() : fecharModalRecurso())}
                    style={StyleSheet.absoluteFill}
                  />
                  <View style={styles.modalCadastro}>
                    {/* Título, textos dos campos e rótulos das abas. */}
                    <Text style={styles.tituloModalCadastro}>
                      {entryModalTab === 'category'
                        ? categoryModalMode === 'edit' ? 'Editar categoria' : 'Nova categoria'
                        : resourceModalMode === 'edit' ? 'Editar recurso' : 'Novo recurso'}
                    </Text>
                    {/* Placeholders, limites de texto e tipo de teclado dos campos. */}
                    <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={styles.conteudoComAlturaLimitada}>
                      {entryModalTab === 'category' ? (
                        <>
                          <Text style={styles.rotuloCampoModal}>
                            Nome da categoria<Text style={styles.asteriscoObrigatorio}> *</Text>
                          </Text>
                          <TextInput
                            accessibilityLabel="Nome da categoria, obrigatório"
                            autoFocus
                            maxLength={32}
                            onChangeText={setCategoryName}
                            onSubmitEditing={salvarCategoria}
                            placeholder="Nome da categoria"
                            placeholderTextColor="#B8B4C6"
                            returnKeyType="done"
                            style={styles.campoModalCadastro}
                            value={categoryName}
                          />
                        </>
                      ) : (
                        <>
                          {/* Placeholder e limite do nome do recurso. */}
                          <Text style={styles.rotuloCampoModal}>
                            Nome do recurso<Text style={styles.asteriscoObrigatorio}> *</Text>
                          </Text>
                          <TextInput
                            accessibilityLabel="Nome do recurso, obrigatório"
                            autoFocus
                            maxLength={32}
                            onChangeText={setResourceName}
                            placeholder="Nome do recurso"
                            placeholderTextColor="#B8B4C6"
                            style={styles.campoModalCadastro}
                            value={resourceName}
                          />
                          {/* Teclado e limite de quantidade do recurso. */}
                          <Text style={[styles.rotuloCampoModal, styles.rotuloComEspacamento]}>
                            Quantidade<Text style={styles.asteriscoObrigatorio}> *</Text>
                          </Text>
                          <TextInput
                            accessibilityLabel="Quantidade do recurso, obrigatório"
                            keyboardType="numeric"
                            maxLength={9}
                            onChangeText={(value) => setResourceQuantity(value.replace(/[^0-9]/g, ''))}
                            placeholder="Quantidade"
                            placeholderTextColor="#B8B4C6"
                            style={[styles.campoModalCadastro, styles.campoQuantidadeRecursoModal]}
                            value={resourceQuantity}
                          />
                          {/* botão de seleção de categoria */}
                          <Text style={[styles.rotuloCampoModal, styles.rotuloComEspacamento]}>
                            Categoria<Text style={styles.asteriscoObrigatorio}> *</Text>
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded: resourceDropdownOpen }}
                            onPress={() => setResourceDropdownOpen((isOpen) => !isOpen)}
                            style={({ pressed }) => [styles.seletorRecursoModal, styles.seletorAposRotulo, pressed && styles.botaoPressionado]}
                          >
                            <Text style={styles.textoSeletorRecursoModal}>
                              {resourceCategory || 'Escolha uma categoria'}
                            </Text>
                            <Text style={styles.setaSeletorRecursoModal}>{resourceDropdownOpen ? '^' : 'v'}</Text>
                          </Pressable>
                          {resourceDropdownOpen && (
                            <View style={styles.opcoesRecursoModal}>
                              {resourceCategoryOptions.map((category) => (
                                <Pressable
                                  accessibilityRole="button"
                                  key={category}
                                  onPress={() => {
                                    setResourceCategory(category);
                                    setResourceDropdownOpen(false);
                                  }}
                                  style={({ pressed }) => [styles.opcaoRecursoModal, pressed && styles.botaoPressionado]}
                                >
                                  <Text style={styles.textoOpcaoRecursoModal}>{category}</Text>
                                </Pressable>
                              ))}
                            </View>
                          )}
                        </>
                      )}
                    </ScrollView>
                    <View style={styles.acoesModalCadastro}>
                      {/* botão de cancelar a edição de recurso */}
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => (entryModalTab === 'category' ? fecharModalCategoria() : fecharModalRecurso())}
                        style={({ pressed }) => [styles.botaoModalCadastro, pressed && styles.botaoPressionado]}
                      >
                        <Text style={styles.textoBotaoModal}>Cancelar</Text>
                      </Pressable>
                      {/* botão de salvar a edição de recurso */}
                      <Pressable
                        accessibilityRole="button"
                        disabled={entryModalTab === 'category'
                          ? categoryName.trim().length === 0
                          : resourceName.trim().length === 0 || resourceQuantity.trim().length === 0 || resourceCategory.length === 0}
                        onPress={entryModalTab === 'category' ? salvarCategoria : salvarRecurso}
                        style={({ pressed }) => [
                          styles.botaoModalCadastro,
                          (entryModalTab === 'category'
                            ? categoryName.trim().length === 0
                            : resourceName.trim().length === 0 || resourceQuantity.trim().length === 0 || resourceCategory.length === 0) && styles.toolbarBotaoDesabilitado,
                          pressed && styles.botaoPressionado,
                        ]}
                      >
                        {/* texto do botão de salvar a edição de recurso */}
                        <Text style={styles.textoBotaoModal}>Salvar</Text>
                      </Pressable>
                    </View>
                    <View style={styles.abasModalCadastro}>
                      {/* Abas de categoria */}
                      <Pressable
                        accessibilityRole="tab"
                        accessibilityState={{ selected: entryModalTab === 'category' }}
                        onPress={() => alternarAbaCadastro('category')}
                        style={({ pressed }) => [
                          styles.abaModalCadastro,
                          entryModalTab === 'category' && styles.componenteSelecionado,
                          pressed && styles.botaoPressionado,
                        ]}
                      >
                        <Text style={[styles.textoAbaModalCadastro, entryModalTab === 'category' && styles.textoAbaModalCadastroSelecionada]}>Categoria</Text>
                      </Pressable>
                      {/* Aba de recurso */}
                      <Pressable
                        accessibilityRole="tab"
                        accessibilityState={{ selected: entryModalTab === 'resource' }}
                        onPress={() => alternarAbaCadastro('resource')}
                        style={({ pressed }) => [
                          styles.abaModalCadastro,
                          entryModalTab === 'resource' && styles.componenteSelecionado,
                          pressed && styles.botaoPressionado,
                        ]}
                      >
                        <Text style={[styles.textoAbaModalCadastro, entryModalTab === 'resource' && styles.textoAbaModalCadastroSelecionada]}>Recurso</Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              </KeyboardAvoidingView>
            </Modal>

            {/* ===== Confirmação visual para a limpeza da lista de recursos ===== */}
            <Modal
              animationType="fade"
              transparent
              visible={confirmacaoLimpezaRecursosVisivel}
              onRequestClose={() => setConfirmacaoLimpezaRecursosVisivel(false)}
            >
              <View style={styles.fundoModal}>
                <View style={styles.modalConfirmacao}>
                  <Text style={styles.tituloModalCadastro}>Limpar lista de recursos?</Text>
                  <Text style={styles.textoModalConfirmacao}>
                    Os recursos visíveis e as atividades associadas serão excluídos. Esta ação não pode ser desfeita.
                  </Text>
                  <View style={styles.acoesModalCadastro}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setConfirmacaoLimpezaRecursosVisivel(false)}
                      style={({ pressed }) => [styles.botaoModalCadastro, pressed && styles.botaoPressionado]}
                    >
                      <Text style={styles.textoBotaoModal}>Cancelar</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={confirmarLimpezaListaRecursos}
                      style={({ pressed }) => [
                        styles.botaoModalCadastro,
                        styles.botaoDestrutivoModal,
                        pressed && styles.botaoPressionado,
                      ]}
                    >
                      <Text style={styles.textoBotaoModal}>Limpar</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            </Modal>
            <BotaoBackupSupabase data={{categoryPages, resources, activities}} onRestore={aplicarBackupRestaurado} />
          </ScrollView>
          {/* Popup de feedback sobre a operação realizada */}
          {feedback !== null && (
            <View style={[styles.popupFeedback, feedback.tipo === 'sucesso' ? styles.popupFeedbackSucesso : styles.popupFeedbackCancelado]}>
              <Text style={styles.textoPopupFeedback}>{feedback.mensagem}</Text>
            </View>
          )}
          <BotaoFlutuanteInicio navigation={navigation} />

          <BotaoFlutuanteAdicionar onPress={abrirModalCadastro} />
        </SafeAreaView>
      );
    }

    return null;
  }

  // ==================== Tela inicial ====================
  return (
    <SafeAreaView style={styles.areaSegura}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
        <View style={styles.cabecalho}>
          <View style={styles.marcaLogo}>
            {/* texto do logo */}
            <Text style={styles.textoLogo}>FH</Text>
          </View>
          {/* Rótulo do produto na tela inicial. */}
          <Text style={styles.rotuloCabecalho}>FARM HELPER</Text>
        </View>

        <View style={styles.destaque}>
          {/* Texto principal da home: subtítulo e chamada. */}
          <Text style={styles.sobretitulo}>BEM-VINDO AO</Text>
          <Text style={styles.titulo}>Farm{ '\n' }Helper</Text>
          <Text style={styles.subtitulo}>
            Transforme recursos espalhados em um plano claro para suas proximas conquistas.
          </Text>
        </View>

        {/* Texto do título que antecede os cartões de navegação. */}
        <Text style={styles.tituloSecao}>O que voce quer fazer?</Text>
        <View style={styles.acoes}>
          {acoesTelaInicial.map((action) => (
            // Pressable cria uma área tocável; pressed permite feedback visual durante o toque.
            <Pressable
              accessibilityRole="button"
              key={action.screen}
              onPress={() => navigation.navigate(action.screen)}
              style={({ pressed }) => [styles.cartaoAcao, pressed && styles.cartaoAcaoPressionado]}
            >
              <View style={styles.iconeAcao}>
                <Text style={styles.textoIconeAcao}>{action.icon}</Text>
              </View>
              <View style={styles.espacoFlexivel}>
                <Text style={styles.rotuloAcao}>{action.eyebrow}</Text>
                <Text style={styles.tituloAcao}>{action.titulo}</Text>
                <Text style={styles.descricaoAcao}>{action.description}</Text>
              </View>
              <Text style={styles.setaAcao}>{'->'}</Text>
            </Pressable>
          ))}
        </View>

          {/* Nota de rodapé com informações sobre os dados salvos. */}
        <Text style={styles.notaRodape}>Dados salvos local no dispositivo.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

// ======================== BOTAO FLUTUANTE DE VOLTAR PARA A TELA INICIAL ========================
function BotaoFlutuanteInicio({
  navigation,
}: {
  navigation: NativeStackNavigationProp<ParametrosDasRotas>;
}) {
  return (
    <Pressable
      accessibilityLabel="Voltar para a tela principal"
      accessibilityRole="button"
      onPress={() => navigation.reset({ index: 0, routes: [{ name: 'home' }] })} // Reseta a pilha de navegação para evitar voltar para telas anteriores.
      style={({ pressed }) => [styles.botaoFlutuanteCasa, pressed && styles.botaoFlutuanteCasaPressionado]}
    >
      {/* Símbolo do botão flutuante; troque apenas o caractere para mudar o ícone. */}
      <Text style={styles.iconeFlutuanteCasa}>⌂</Text>
    </Pressable>
  );
}

// ========================BOTAO FLUTUANTE DE ADICIONAR CATEGORIA OU RECURSO========================
function BotaoFlutuanteAdicionar({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel="Adicionar categoria ou recurso"
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.botaoFlutuanteAdicionar, pressed && styles.botaoFlutuanteCasaPressionado]}
    >
      {/* Símbolo do botão flutuante; troque apenas o caractere para mudar o ícone. */}
      <Text style={styles.iconeFlutuanteAdicionar}>＋</Text>
    </Pressable>
  );
}

// ==================== Estilos: compartilhados e por tela ====================
// Utilitários comuns ficam no início; os estilos específicos seguem agrupados por seção.
const styles = StyleSheet.create({
  // ===== Estilos compartilhados entre telas =====
  areaSegura: {
    flex: 1,
    backgroundColor: '#17171C',
  },
  containerTela: {
    paddingHorizontal: 24,
    paddingTop: 18,
  },
  superficie: {
    backgroundColor: '#24242D',
    borderColor: '#393544',
    borderRadius: 16,
    borderWidth: 1,
  },
  espacoFlexivel: {
    flex: 1,
  },
  containerComRodape: {
    paddingBottom: 110,
  },
  areaBackup: {
    marginTop: 28,
  },
  acoesBackup: {
    flexDirection: 'row',
    gap: 10,
  },
  botaoBackup: {
    alignItems: 'center',
    backgroundColor: '#8B5CF6',
    borderColor: '#C4B5FD',
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 50,
    paddingHorizontal: 8,
  },
  botaoBackupCarregando: {
    opacity: 0.65,
  },
  textoBotaoBackup: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },
  mensagemBackup: {
    color: '#D6D3E0',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 8,
    textAlign: 'center',
  },
  mensagemBackupSucesso: {
    color: '#86EFAC',
  },
  mensagemBackupErro: {
    color: '#FCA5A5',
  },
  conteudoComAlturaLimitada: {
    maxHeight: 360,
  },
  botaoVoltar: {
    alignSelf: 'flex-start', // opções: auto | flex-start | flex-end | center | stretch | baseline
    paddingVertical: 10,
  },
  textoBotaoVoltar: {
    color: '#A78BFA',
    fontSize: 15,
    fontWeight: '800',
  },
  botaoPressionado: {
    backgroundColor: '#302846',
    borderColor: '#A78BFA',
    transform: [{ scale: 0.96 }],
  },
  componenteSelecionado: {
    backgroundColor: '#3A2D5D',
    borderColor: '#A78BFA',
  },
  toolbarBotao: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#5B4A82',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    flexShrink: 1,
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 12,
  },
  botaoToolbarCategoria: {
    minHeight: 52,
    paddingVertical: 14,
  },
  // ===== Aparência dos botões indisponíveis =====
  toolbarBotaoDesabilitado: {
    backgroundColor: '#24242D',
    borderColor: '#454151',
    opacity: 0.42,
  },
  toolbarIcone: {
    color: '#C4B5FD',
    fontSize: 21,
    fontWeight: '700',
    lineHeight: 21,
  },
  toolbarRotulo: {
    color: '#D2CCDF',
    fontSize: 11,
    fontWeight: '700',
  },
  baseIconeRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#3A2D5D',
    borderRadius: 8,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
  },
  textoConcluidoRiscado: {
    color: '#7FBAA6',
    textDecorationLine: 'line-through',
  },
  textoQuantidadeConcluida: {
    color: '#34D399',
  },
  // ===== Estilos da tela inicial =====
  container: {
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 32,
  },
  cabecalho: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    flexDirection: 'row',
    gap: 12,
  },
  marcaLogo: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#8B5CF6',
    borderRadius: 14,
    height: 48,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    transform: [{ rotate: '-6deg' }],
    width: 48,
  },
  textoLogo: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 1,
  },
  rotuloCabecalho: {
    color: '#A7A3B8',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  destaque: {
    paddingTop: 58,
    paddingBottom: 34,
  },
  sobretitulo: {
    color: '#A78BFA',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 2,
    marginBottom: 10,
  },
  titulo: {
    color: '#F5F3FF',
    fontSize: 52,
    fontWeight: '900',
    letterSpacing: -1,
    lineHeight: 52,
  },
  subtitulo: {
    color: '#B8B4C6',
    fontSize: 16,
    lineHeight: 24,
    marginTop: 20,
    maxWidth: 330,
  },
  tituloSecao: {
    color: '#F5F3FF',
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 16,
    marginTop: 36,
  },
  acoes: {
    gap: 12,
  },
  cartaoAcao: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#24242D',
    borderColor: '#393544',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 104,
    padding: 16,
  },
  cartaoAcaoPressionado: {
    backgroundColor: '#302846',
    transform: [{ scale: 0.985 }],
  },
  iconeAcao: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#3A2D5D',
    borderRadius: 12,
    height: 48,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginRight: 14,
    width: 48,
  },
  textoIconeAcao: {
    color: '#C4B5FD',
    fontSize: 24,
    fontWeight: '700',
  },
  rotuloAcao: {
    color: '#A78BFA',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  tituloAcao: {
    color: '#F5F3FF',
    fontSize: 16,
    fontWeight: '800',
    marginBottom: 4,
  },
  descricaoAcao: {
    color: '#AAA6BA',
    fontSize: 12,
    lineHeight: 17,
  },
  setaAcao: {
    color: '#A78BFA',
    fontSize: 17,
    fontWeight: '800',
    marginLeft: 8,
  },
  notaRodape: {
    color: '#777386',
    fontSize: 11,
    marginTop: 28,
    textAlign: 'center',
  },
  // ===== Estilos da tela de tutoriais =====
  containerTutorial: {
    paddingBottom: 160,
  },
  cabecalhoInterno: {
    paddingBottom: 30,
    paddingTop: 42,
  },
  tituloTutorial: {
    color: '#F5F3FF',
    fontSize: 34,
    fontWeight: '900',
    lineHeight: 39,
  },
  introducaoTutorial: {
    color: '#B8B4C6',
    fontSize: 15,
    lineHeight: 22,
    marginTop: 14,
  },
  fluxoTutorial: {
    paddingLeft: 2,
  },
  linhaHorizontal: {
    flexDirection: 'row',
  },
  numeroEtapaTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#8B5CF6',
    borderRadius: 15,
    height: 30,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginRight: 12,
    width: 30,
  },
  textoNumeroEtapaTutorial: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '900',
  },
  conteudoFlexivel: {
    flex: 1,
    minWidth: 0,
  },
  tituloEtapaTutorial: {
    color: '#F5F3FF',
    fontSize: 18,
    fontWeight: '900',
    marginBottom: 7,
  },
  descricaoEtapaTutorial: {
    color: '#FFFFFF',
    fontSize: 13,
    lineHeight: 19,
  },
  conectorTutorial: {
    backgroundColor: '#4B4265',
    height: 28,
    marginLeft: 15,
    width: 1,
  },
  exemploCategoriaTutorial: {
    borderRadius: 12,
    marginTop: 14,
    padding: 12,
  },
  rotuloExemploTutorial: {
    color: '#A78BFA',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 1,
    marginBottom: 9,
  },
  gradeCategoriaTutorial: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  etiquetaCategoriaTutorial: {
    backgroundColor: '#3A2D5D',
    borderColor: '#55427D',
    borderRadius: 7,
    borderWidth: 1,
    flexBasis: '46%',
    flexGrow: 1,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
  textoEtiquetaCategoriaTutorial: {
    color: '#DDD1FF',
    fontSize: 11,
    fontWeight: '800',
  },
  exemploRecursoTutorial: {
    borderRadius: 12,
    marginTop: 14,
    paddingHorizontal: 10,
  },
  linhaRecursoTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    minHeight: 48,
  },
  iconeRecursoTutorial: {
    height: 26,
    marginRight: 9,
    width: 26,
  },
  textoIconeRecursoTutorial: {
    color: '#C4B5FD',
    fontSize: 13,
    fontWeight: '900',
  },
  nomeRecursoTutorial: {
    color: '#F5F3FF',
    flex: 1,
    fontSize: 12,
    fontWeight: '800',
  },
  quantidadeRecursoTutorial: {
    color: '#A78BFA',
    fontSize: 12,
    fontWeight: '900',
  },
  exemploAtividadeTutorial: {
    borderRadius: 12,
    marginTop: 14,
    paddingHorizontal: 12,
  },
  cabecalhoAtividadeTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    minHeight: 43,
  },
  nomeAtividadeTutorial: {
    color: '#F5F3FF',
    fontSize: 12,
    fontWeight: '900',
  },
  categoriaAtividadeTutorial: {
    color: '#A78BFA',
    fontSize: 9,
    fontWeight: '800',
    marginTop: 3,
  },
  situacaoAtividadeTutorial: {
    backgroundColor: '#166534',
    borderColor: '#4ADE80',
    borderRadius: 5,
    borderWidth: 1,
    color: '#DCFCE7',
    fontSize: 8,
    fontWeight: '900',
    paddingHorizontal: 6,
    paddingVertical: 5,
  },
  tempoConstrucaoTutorial: {
    alignItems: 'center',
    backgroundColor: '#17171C',
    borderColor: '#393544',
    borderRadius: 5,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  rotuloTempoConstrucaoTutorial: {
    color: '#B8B4C6',
    fontSize: 8,
    fontWeight: '900',
  },
  valorTempoConstrucaoTutorial: {
    color: '#C4B5FD',
    fontSize: 12,
    fontWeight: '900',
  },
  botaoConstrucaoTutorial: {
    alignItems: 'center',
    backgroundColor: '#8B5CF6',
    borderColor: '#C4B5FD',
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
    marginBottom: 12,
    marginTop: 10,
    minHeight: 38,
  },
  textoBotaoConstrucaoTutorial: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
  },
  descricaoPosAtividadeTutorial: {
    color: '#B8B4C6',
    fontSize: 11,
    lineHeight: 17,
    marginTop: 8,
  },
  linhaRecursoAtividadeTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    minHeight: 37,
  },
  textoRecursoTutorial: {
    color: '#FFFFFF',
    flex: 1,
    fontSize: 11,
    fontWeight: '700',
  },
  quantidadeMetaTutorial: {
    color: '#F5F3FF',
    fontSize: 11,
    fontWeight: '900',
  },
  acaoAdicionarTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#3A2D5D',
    borderColor: '#8B5CF6',
    borderRadius: 8,
    borderWidth: 1,
    height: 30,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginLeft: 8,
    width: 30,
  },
  textoAcaoAdicionarTutorial: {
    color: '#FFFFFF',
    fontSize: 19,
    fontWeight: '700',
    lineHeight: 22,
  },
  dicaTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#28233A',
    borderColor: '#493B6D',
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    marginTop: 30,
    padding: 13,
  },
  iconeDicaTutorial: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#8B5CF6',
    borderRadius: 10,
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
    height: 20,
    lineHeight: 20,
    marginRight: 10,
    textAlign: 'center',
    width: 20,
  },
  textoDicaTutorial: {
    color: '#FFFFFF',
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
  },
  // ===== Estilos da tela de atividades e detalhe =====
  cabecalhoFixadoAtividades: {
    paddingHorizontal: 24,
    paddingTop: 18,
  },
  cabecalhoAtividades: {
    alignItems: 'flex-end', // opções: flex-start | flex-end | center | stretch | baseline
    flexDirection: 'row',
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    paddingBottom: 20,
    paddingTop: 24,
  },
  abasAtividades: {
    flexDirection: 'row',
    gap: 12,
    paddingBottom: 14,
  },
  botaoAbaAtividades: {
    alignItems: 'center',
    backgroundColor: '#24242D',
    borderColor: '#514B60',
    borderRadius: 12,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 68,
    paddingHorizontal: 10,
    paddingVertical: 12,
  },
  botaoAbaAtividadesSelecionado: {
    backgroundColor: '#3A2D5D',
    borderColor: '#A78BFA',
  },
  textoAbaAtividades: {
    color: '#B8B4C6',
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },
  textoAbaAtividadesSelecionado: {
    color: '#F5F3FF',
  },
  listaVirtualizadaAtividades: {
    flex: 1,
  },
  tituloAtividades: {
    color: '#F5F3FF',
    fontSize: 36,
    fontWeight: '900',
    lineHeight: 40,
  },
  contadorAtividades: {
    color: '#A78BFA',
    flexShrink: 1,
    fontSize: 11,
    fontWeight: '800',
    marginBottom: 4,
    marginLeft: 12,
  },
  atividadesVazio: {
    color: '#B8B4C6',
    fontSize: 14,
    paddingVertical: 24,
    textAlign: 'center',
  },
  modalDetalheAtividade: {
    backgroundColor: '#17171C',
    flex: 1,
  },
  rodapeDetalheAtividade: {
    borderTopColor: '#393544',
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  avisoDetalheAtividade: {
    color: '#B8B4C6',
    fontSize: 13,
    textAlign: 'center',
  },
  estadoConstrucao: {
    alignItems: 'center',
    backgroundColor: '#2E2D38',
    borderColor: '#5B4A82',
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
  },
  rotuloEstadoConstrucao: {
    color: '#C4B5FD',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  tempoRestanteConstrucao: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '900',
    marginTop: 4,
  },
  botaoAcaoConstrucao: {
    alignItems: 'center',
    backgroundColor: '#8B5CF6',
    borderColor: '#C4B5FD',
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 52,
  },
  textoBotaoAcaoConstrucao: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '900',
  },
  botaoExcluirAtividadeDetalhe: {
    alignItems: 'center',
    backgroundColor: '#991B1B',
    borderColor: '#EF4444',
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    marginHorizontal: 20,
    marginTop: 12,
    minHeight: 56,
  },
  textoBotaoExcluirAtividadeDetalhe: {
    color: '#FEE2E2',
    fontSize: 16,
    fontWeight: '900',
  },
  cabecalhoModalDetalheAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: 16,
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  tituloDetalheAtividade: {
    color: '#F5F3FF',
    fontSize: 25,
    fontWeight: '900',
  },
  categoriaDetalheAtividade: {
    color: '#A78BFA',
    fontSize: 13,
    fontWeight: '800',
    marginTop: 4,
  },
  botaoFecharDetalheAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#24242D',
    borderColor: '#5B4A82',
    borderRadius: 22,
    borderWidth: 1,
    height: 44,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    width: 44,
  },
  textoBotaoFecharDetalheAtividade: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
  listaDetalheAtividade: {
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  linhaDetalheAtividade: {
    backgroundColor: '#24242D',
    borderColor: '#393544',
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 10,
    padding: 12,
  },
  cabecalhoLinhaDetalheAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
  },
  informacoesRecursoDetalheAtividade: {
    flex: 1,
    gap: 6,
    minWidth: 0,
  },
  nomeRecursoDetalheAtividade: {
    color: '#F5F3FF',
    fontSize: 15,
    fontWeight: '800',
  },
  quantidadeRecursoDetalheAtividade: {
    alignSelf: 'flex-start', // opções: auto | flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#17171C',
    borderRadius: 6,
    color: '#D2CCDF',
    fontSize: 13,
    fontWeight: '900',
    overflow: 'hidden',
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  botaoAdicionarRecursoDetalhe: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#3A2D5D',
    borderColor: '#8B5CF6',
    borderRadius: 10,
    borderWidth: 1,
    height: 44,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    width: 44,
  },
  botaoAdicionarRecursoLista: {
    height: 48,
    marginLeft: 10,
    width: 48,
  },
  componenteDesabilitado: {
    opacity: 0.45,
  },
  iconeAdicionarRecursoDetalhe: {
    color: '#FFFFFF',
    fontSize: 26,
    fontWeight: '500',
    lineHeight: 30,
  },
  formularioAdicionarEstoque: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
  },
  campoQuantidadeAdquirida: {
    backgroundColor: '#17171C',
    borderColor: '#817B91',
    borderRadius: 8,
    borderWidth: 1,
    color: '#FFFFFF',
    flex: 1,
    fontSize: 15,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  botaoConfirmarAdicao: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#166534',
    borderColor: '#4ADE80',
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    minWidth: 96,
    paddingHorizontal: 12,
  },
  textoConfirmarAdicao: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  listaAtividades: {
    flexGrow: 1,
    gap: 18,
    marginTop: 24,
    paddingBottom: 130,
    paddingHorizontal: 24,
  },
  listaRecursosNecessarios: {
    gap: 8,
  },
  categoriaRecursosNecessarios: {
    borderBottomColor: '#514B60',
    borderBottomWidth: 1,
    color: '#A78BFA',
    fontSize: 17,
    fontWeight: '900',
    marginTop: 12,
    paddingBottom: 9,
  },
  linhaRecursoNecessario: {
    alignItems: 'center',
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    minHeight: 52,
    paddingHorizontal: 8,
  },
  cartaoAtividade: {
    minHeight: 196,
    overflow: 'hidden',
    width: '100%',
  },
  cartaoAtividadePressionado: {
    backgroundColor: '#302846',
    borderColor: '#8B5CF6',
  },
  contadorConstrucao: {
    color: '#C4B5FD',
    fontSize: 12,
    fontWeight: '800',
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  cabecalhoCartaoAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    minHeight: 64,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  nomeAtividade: {
    color: '#F5F3FF',
    fontSize: 17,
    fontWeight: '900',
  },
  categoriaAtividade: {
    color: '#A78BFA',
    fontSize: 11,
    fontWeight: '800',
    marginTop: 3,
  },
  tempoConstrucaoAtividade: {
    color: '#C4B5FD',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 4,
  },
  situacaoAtividade: {
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  situacaoAtividadePendente: {
    backgroundColor: '#991B1B',
    borderColor: '#EF4444',
    borderWidth: 1,
  },
  situacaoAtividadeConcluida: {
    backgroundColor: '#166534',
    borderColor: '#4ADE80',
    borderWidth: 1,
  },
  situacaoAtividadeConstruindo: {
    backgroundColor: '#3A2D5D',
    borderColor: '#8B5CF6',
    borderWidth: 1,
  },
  textoSituacaoAtividade: {
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  textoSituacaoPendente: {
    color: '#FEE2E2',
  },
  textoSituacaoConcluida: {
    color: '#DCFCE7',
  },
  textoSituacaoConstruindo: {
    color: '#DDD1FF',
  },
  listaRecursosAtividade: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  linhaRecursoAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    minHeight: 42,
    paddingHorizontal: 4,
  },
  caixaRecursoAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#817B91',
    borderRadius: 5,
    borderWidth: 2,
    height: 20,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginRight: 10,
    width: 20,
  },
  caixaRecursoAtividadeCompleta: {
    backgroundColor: '#34D399',
    borderColor: '#34D399',
  },
  marcaRecursoAtividade: {
    color: '#17231F',
    fontSize: 14,
    fontWeight: '900',
  },
  nomeRecursoAtividade: {
    color: '#FFFFFF',
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  quantidadeRecursoAtividade: {
    color: '#F5F3FF',
    fontSize: 13,
    fontWeight: '900',
    minWidth: 44,
    textAlign: 'right',
  },
  maisRecursosAtividade: {
    color: '#A78BFA',
    fontSize: 11,
    fontWeight: '800',
    paddingTop: 8,
    textAlign: 'center',
  },
  // ===== Estilos da tela de categorias e recursos =====
  tituloOrganizacao: {
    color: '#F5F3FF',
    fontSize: 32,
    fontWeight: '900',
    lineHeight: 37,
  },
  cabecalhoSecao: {
    alignItems: 'flex-end', // opções: flex-start | flex-end | center | stretch | baseline
    flexDirection: 'row',
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginBottom: 12,
  },
  cabecalhoSecaoEspacado: {
    marginTop: 32,
  },
  categoriaTitulo: {
    color: '#F5F3FF',
    fontSize: 19,
    fontWeight: '800',
  },
  categoriaDica: {
    color: '#FFFFFF',
    fontSize: 11,
    marginTop: 4,
  },
  rotuloPagina: {
    color: '#A78BFA',
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 2,
  },
  conteudoRecortado: {
    overflow: 'hidden',
  },
  paginaCategoria: {
    flexShrink: 0,
  },
  gradeCategoria: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    padding: 12,
  },
  itemCategoria: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#2E2D38',
    borderColor: '#454151',
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    height: 52,
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    paddingHorizontal: 12,
    flexBasis: '45%',
    flexGrow: 1,
    flexShrink: 1,
  },
  itemCategoriaPressionado: {
    opacity: 0.78,
  },
  textoItemCategoria: {
    color: '#F5F3FF',
    fontSize: 13,
    fontWeight: '800',
  },
  textoItemCategoriaSelecionado: {
    color: '#DDD1FF',
  },
  seletorCategoria: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#817B91',
    borderRadius: 9,
    borderWidth: 2,
    height: 18,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    width: 18,
  },
  seletorCategoriaSelecionado: {
    borderColor: '#C4B5FD',
  },
  pontoSeletorCategoria: {
    backgroundColor: '#C4B5FD',
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  toolbarCategoria: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#393544',
    borderTopWidth: 1,
    flexDirection: 'row',
    gap: 8,
    minHeight: 64,
    paddingHorizontal: 10,
  },
  toolbarDivisor: {
    backgroundColor: '#454151',
    height: 28,
    width: 1,
  },
  botaoPagina: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#5B4A82',
    borderRadius: 8,
    borderWidth: 1,
    height: 56,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    width: 56,
  },
  setaPagina: {
    color: '#C4B5FD',
    fontSize: 30,
    fontWeight: '700',
  },
  toolbarRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  acaoToolbarRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    flexDirection: 'row',
    flexShrink: 1,
  },
  botaoAcaoRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#5B4A82',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 4,
    marginLeft: 8,
    minHeight: 48,
    paddingHorizontal: 8,
    paddingVertical: 12,
  },
  linhaRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    flexDirection: 'row',
    minHeight: 58,
    paddingHorizontal: 12,
  },
  acoesLinhaRecurso: {
    flexDirection: 'row',
    gap: 8,
  },
  identidadeRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    flex: 1,
    flexDirection: 'row',
    minWidth: 0,
  },
  iconeRecurso: {
    height: 32,
    marginRight: 10,
    width: 32,
  },
  textoIconeRecurso: {
    color: '#C4B5FD',
    fontSize: 16,
    fontWeight: '800',
  },
  nomeRecurso: {
    color: '#F5F3FF',
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '800',
  },
  quantidadeRecurso: {
    color: '#B8B4C6',
    fontSize: 13,
    fontWeight: '800',
    marginHorizontal: 8,
    minWidth: 34,
    textAlign: 'right',
  },
  botaoIconeRecurso: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    borderColor: '#5B4A82',
    borderRadius: 8,
    borderWidth: 1,
    height: 48,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    width: 48,
  },
  textoBotaoRecurso: {
    color: '#C4B5FD',
    fontSize: 21,
    fontWeight: '700',
  },
  // ===== Estilos dos modais =====
  textoBotaoModal: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  fundoModal: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: 'rgba(0, 0, 0, 0.68)',
    flex: 1,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    padding: 20,
  },
  modalCadastro: {
    backgroundColor: '#24242D',
    borderColor: '#5B4A82',
    borderRadius: 16,
    borderWidth: 1,
    maxWidth: 420,
    padding: 18,
    width: '100%',
  },
  modalConfirmacao: {
    backgroundColor: '#24242D',
    borderColor: '#5B4A82',
    borderRadius: 16,
    borderWidth: 1,
    maxWidth: 420,
    padding: 18,
    width: '100%',
  },
  textoModalConfirmacao: {
    color: '#B8B4C6',
    fontSize: 14,
    lineHeight: 21,
  },
  tituloModalCadastro: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '900',
    marginBottom: 14,
  },
  // ===== Identificação dos campos obrigatórios nos formulários =====
  rotuloCampoModal: {
    color: '#D2CCDF',
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 6,
    marginTop: 12,
  },
  rotuloComEspacamento: {
    marginTop: 12,
  },
  asteriscoObrigatorio: {
    color: '#EF4444',
    fontWeight: '900',
  },
  campoModalCadastro: {
    backgroundColor: '#17171C',
    borderColor: '#817B91',
    borderRadius: 10,
    borderWidth: 1,
    color: '#FFFFFF',
    fontSize: 16,
    minHeight: 52,
    paddingHorizontal: 14,
  },
  abasModalCadastro: {
    borderTopColor: '#393544',
    borderTopWidth: 1,
    flexDirection: 'row',
    gap: 8,
    marginTop: 16,
    paddingTop: 12,
  },
  abaModalCadastro: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#17171C',
    borderColor: '#454151',
    borderRadius: 8,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    minHeight: 44,
  },
  textoAbaModalCadastro: {
    color: '#B8B4C6',
    fontSize: 13,
    fontWeight: '700',
  },
  textoAbaModalCadastroSelecionada: {
    color: '#FFFFFF',
  },
  campoQuantidadeRecursoModal: {
    marginTop: 0,
  },
  acoesModalCadastro: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  botaoModalCadastro: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#24242D',
    borderColor: '#5B4A82',
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    minHeight: 52,
    paddingHorizontal: 12,
  },
  botaoDestrutivoModal: {
    backgroundColor: '#991B1B',
    borderColor: '#EF4444',
  },
  linhaEntradaModalAtividade: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  rotulosEntradaModalAtividade: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  rotuloSeletorRecurso: {
    flex: 1,
    marginBottom: 0,
  },
  rotuloQuantidadeRecurso: {
    marginBottom: 0,
    textAlign: 'center',
    width: 72,
  },
  seletorRecursoModalAtividade: {
    flex: 1,
    marginTop: 0,
  },
  seletorAposRotulo: {
    marginTop: 0,
  },
  quantidadeModalAtividade: {
    backgroundColor: '#17171C',
    borderColor: '#817B91',
    borderRadius: 10,
    borderWidth: 1,
    color: '#FFFFFF',
    fontSize: 15,
    minHeight: 52,
    paddingHorizontal: 12,
    textAlign: 'center',
    width: 72,
  },
  botaoAdicionarRecursoModalAtividade: {
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginTop: 10,
  },
  rotuloTempoConstrucao: {
    color: '#D2CCDF',
    fontSize: 13,
    fontWeight: '800',
    marginTop: 16,
  },
  ajudaTempoConstrucao: {
    color: '#A7A1B5',
    fontSize: 12,
    marginTop: 4,
  },
  entradaTempoConstrucao: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'flex-start',
    marginTop: 8,
  },
  campoTempoConstrucao: {
    backgroundColor: '#17171C',
    borderColor: '#5B4A82',
    borderRadius: 8,
    borderWidth: 1,
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    minHeight: 48,
    paddingHorizontal: 8,
    textAlign: 'center',
    width: 62,
  },
  separadorTempoConstrucao: {
    color: '#C4B5FD',
    fontSize: 20,
    fontWeight: '800',
  },
  avisoTempoConstrucao: {
    color: '#FCA5A5',
    fontSize: 12,
    marginTop: 6,
  },
  listaSelecionadosModalAtividade: {
    backgroundColor: '#17171C',
    borderColor: '#393544',
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 12,
    overflow: 'hidden',
  },
  mensagemVaziaModalAtividade: {
    color: '#FFFFFF',
    fontSize: 12,
    padding: 12,
  },
  seletorRecursoModal: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#24242D',
    borderColor: '#5B4A82',
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    marginTop: 10,
    minHeight: 52,
    paddingHorizontal: 14,
  },
  textoSeletorRecursoModal: {
    color: '#FFFFFF',
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
  },
  setaSeletorRecursoModal: {
    color: '#C4B5FD',
    fontSize: 18,
    fontWeight: '900',
    marginLeft: 10,
  },
  opcoesRecursoModal: {
    backgroundColor: '#17171C',
    borderColor: '#5B4A82',
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 6,
    maxHeight: 150,
    overflow: 'hidden',
  },
  listaOpcoesRecursoModal: {
    maxHeight: 148,
  },
  opcaoRecursoModal: {
    borderBottomColor: '#393544',
    borderBottomWidth: 1,
    minHeight: 44,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    paddingHorizontal: 12,
  },
  textoOpcaoRecursoModal: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  // ===== Estilos de popup e botões flutuantes =====
  popupFeedback: {
    alignSelf: 'center', // opções: auto | flex-start | flex-end | center | stretch | baseline
    borderRadius: 10,
    borderWidth: 1,
    left: 20,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: 'absolute',
    right: 20,
    top: 14,
    zIndex: 2,
  },
  popupFeedbackSucesso: {
    backgroundColor: '#166534',
    borderColor: '#4ADE80',
  },
  popupFeedbackCancelado: {
    backgroundColor: '#991B1B',
    borderColor: '#EF4444',
  },
  textoPopupFeedback: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    textAlign: 'center',
  },
  botaoFlutuanteCasa: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#8B5CF6',
    borderColor: '#C4B5FD',
    borderRadius: 28,
    borderWidth: 1,
    bottom: 72,
    elevation: 8,
    height: 56,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    left: 20,
    position: 'absolute',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    width: 56,
  },
  botaoFlutuanteCasaPressionado: {
    backgroundColor: '#7546DA',
    transform: [{ scale: 0.94 }],
  },
  iconeFlutuanteCasa: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '900',
    lineHeight: 32,
  },
  botaoFlutuanteAdicionar: {
    alignItems: 'center', // opções: flex-start | flex-end | center | stretch | baseline
    backgroundColor: '#8B5CF6',
    borderColor: '#C4B5FD',
    borderRadius: 28,
    borderWidth: 1,
    bottom: 72,
    elevation: 8,
    height: 56,
    justifyContent: 'center', // opções: flex-start | flex-end | center | space-between | space-around | space-evenly
    position: 'absolute',
    right: 20,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    width: 56,
  },
  iconeFlutuanteAdicionar: {
    color: '#FFFFFF',
    fontSize: 32,
    fontWeight: '500',
    lineHeight: 36,
  },
});
