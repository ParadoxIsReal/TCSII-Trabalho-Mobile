// Recurso individual vinculado a uma categoria e pertencente ao estoque local.
export type Recurso = {
  id: string;
  icon: string;
  name: string;
  quantity: string;
  category: string;
};

// Atividade a ser concluída, incluindo requisitos e estado da construção.
export type Atividade = {
  id: string;
  name: string;
  category: string;
  resources: { name: string; required: number }[];
  tempoConstrucaoSegundos: number;
  terminaConstrucaoEm?: number;
  idNotificacao?: string;
};

// Estado persistido compartilhado pelas telas do aplicativo.
export type DadosAplicativo = {
  categoryPages: string[][];
  resources: Recurso[];
  activities: Atividade[];
};

// Valor exposto pelo contexto aos componentes internos do aplicativo.
export type ValorContextoDadosAplicativo = DadosAplicativo & {
  setCategoryPages: React.Dispatch<React.SetStateAction<string[][]>>;
  setResources: React.Dispatch<React.SetStateAction<Recurso[]>>;
  setActivities: React.Dispatch<React.SetStateAction<Atividade[]>>;
};

// Formato antigo aceito na migração para preservar construções já persistidas.
export type AtividadeLegada = Partial<Atividade>
  & Pick<Atividade, 'name' | 'category' | 'resources'>
  & {
    activityId?: unknown;
    constructionTimeSeconds?: unknown;
    constructionEndsAt?: unknown;
    notificationId?: unknown;
  };
