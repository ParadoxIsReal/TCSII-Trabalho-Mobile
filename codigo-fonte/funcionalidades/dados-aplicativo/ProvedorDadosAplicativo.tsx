import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {createContext, useContext, useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {paginasCategoriasIniciais, recursosIniciais} from './dadosIniciais';
import type {Atividade, DadosAplicativo, ValorContextoDadosAplicativo, AtividadeLegada, Recurso} from './tipos';

// Chave única: o mesmo registro JSON mantém categorias, recursos e atividades sincronizados.
const CHAVE_DADOS_APLICATIVO = 'farm-helper-app-data';
const ContextoDadosAplicativo = createContext<ValorContextoDadosAplicativo | null>(null);

// Provider centraliza hidratação, persistência e compartilhamento do estado do domínio.
export function ProvedorDadosAplicativo({children}: {children: ReactNode}) {
  const [categoryPages, setCategoryPages] = useState<string[][]>(paginasCategoriasIniciais);
  const [resources, setResources] = useState<Recurso[]>(recursosIniciais);
  const [activities, setActivities] = useState<Atividade[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    let componenteMontado = true;

    const carregarDados = async () => {
      try {
        const dadosSalvos = await AsyncStorage.getItem(CHAVE_DADOS_APLICATIVO);

        if (dadosSalvos !== null) {
          const dadosInterpretados = JSON.parse(dadosSalvos) as Partial<DadosAplicativo>;

          if (Array.isArray(dadosInterpretados.categoryPages)) {
            setCategoryPages(dadosInterpretados.categoryPages);
          }
          if (Array.isArray(dadosInterpretados.resources)) {
            setResources(dadosInterpretados.resources);
          }
          if (Array.isArray(dadosInterpretados.activities)) {
            setActivities(dadosInterpretados.activities.map((atividade, indice) => {
              const atividadeLegada = atividade as AtividadeLegada;
              const duracaoSalva = atividadeLegada.tempoConstrucaoSegundos
                ?? atividadeLegada.constructionTimeSeconds;
              const horarioTerminoSalvo = atividadeLegada.terminaConstrucaoEm
                ?? atividadeLegada.constructionEndsAt;
              const idNotificacaoSalvo = atividadeLegada.idNotificacao
                ?? atividadeLegada.notificationId;

              return {
                id: typeof atividadeLegada.id === 'string' && atividadeLegada.id.length > 0
                  ? atividadeLegada.id
                  : `legacy-${indice}-${atividadeLegada.name}`,
                name: atividadeLegada.name,
                category: atividadeLegada.category,
                resources: atividadeLegada.resources,
                tempoConstrucaoSegundos: typeof duracaoSalva === 'number'
                  && Number.isSafeInteger(duracaoSalva)
                  && duracaoSalva >= 0
                  ? duracaoSalva
                  : 0,
                terminaConstrucaoEm: typeof horarioTerminoSalvo === 'number'
                  && Number.isSafeInteger(horarioTerminoSalvo)
                  ? horarioTerminoSalvo
                  : undefined,
                idNotificacao: typeof idNotificacaoSalvo === 'string'
                  ? idNotificacaoSalvo
                  : undefined,
              };
            }));
          }
        }
      } catch (error) {
        console.warn('Não foi possível carregar os dados salvos.', error);
      } finally {
        if (componenteMontado) {
          setIsLoaded(true);
        }
      }
    };

    void carregarDados();
    return () => {
      componenteMontado = false;
    };
  }, []);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    const dadosAplicativo: DadosAplicativo = {categoryPages, resources, activities};
    AsyncStorage.setItem(CHAVE_DADOS_APLICATIVO, JSON.stringify(dadosAplicativo)).catch((error) => {
      console.warn('Não foi possível salvar os dados.', error);
    });
  }, [activities, categoryPages, isLoaded, resources]);

  if (!isLoaded) {
    return null;
  }

  return (
    <ContextoDadosAplicativo.Provider value={{
      categoryPages,
      resources,
      activities,
      setCategoryPages,
      setResources,
      setActivities,
    }}>
      {children}
    </ContextoDadosAplicativo.Provider>
  );
}

export function useDadosAplicativo(): ValorContextoDadosAplicativo {
  const dadosAplicativo = useContext(ContextoDadosAplicativo);

  if (dadosAplicativo === null) {
    throw new Error('useDadosAplicativo deve ser usado dentro de ProvedorDadosAplicativo.');
  }

  return dadosAplicativo;
}
