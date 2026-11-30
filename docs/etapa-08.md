# Etapa 08 - Segurança, testes e qualidade

## 1. Informações sensíveis e proteção

O projeto não contém a chave `service_role`, chaves privadas ou credenciais secretas no código-fonte.

- A URL do Supabase e a chave pública são fornecidas pelas variáveis `EXPO_PUBLIC_SUPABASE_URL` e `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- Os nomes das variáveis constam em [.env.example](../.env.example); o arquivo real `.env` é ignorado pelo Git e não deve ser enviado ao repositório.
- A chave Publishable é uma credencial destinada ao uso público no aplicativo e não substitui as políticas de segurança do banco.
- O JWT da sessão Supabase e o refresh token são persistidos pelo adaptador `armazenamentoSeguroSessao`, implementado em [codigo-fonte/servicos/backupSupabase.ts](../codigo-fonte/servicos/backupSupabase.ts). Esse adaptador utiliza `expo-secure-store`, que usa cofres nativos como o Keychain ou o armazenamento seguro do Android.
- Os dados locais de categorias, recursos e atividades são armazenados pelo AsyncStorage. Esses dados não são considerados credenciais, mas continuam sujeitos à proteção geral do dispositivo.
- A sessão anônima é criada somente na primeira operação remota e renovada enquanto o aplicativo está ativo.

O `.env` real não está presente neste workspace. Assim, as operações remotas permanecem desabilitadas até o usuário copiar o arquivo de exemplo e configurar as duas variáveis do Supabase.

## 2. Comunicação segura

Todas as conexões externas deste projeto são realizadas pelo SDK `@supabase/supabase-js`.

- A função `obterClienteSupabase()` valida a URL com `new URL(...)`.
- URL HTTP, URL inválida ou URL sem nome de host são rejeitadas antes da criação do cliente.
- Somente URLs com protocolo `https:` podem continuar até `createClient(...)`.
- O backup e a restauração são bloqueados na versão web e usam somente Android ou iOS.
- Os dados são enviados por operações `UPSERT` e `SELECT` sobre `app_backups`; a restauração valida o formato recebido antes de alterar o estado local.

## 3. Tokens e credenciais

O projeto não utiliza credenciais privadas no cliente.

- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` identifica o projeto Supabase no SDK.
- O JWT recebido em uma sessão anônima é usado pelo SDK nas requisições autenticadas.
- A sessão é persistida no `expo-secure-store`.
- `autoRefreshToken` mantém a sessão atualizada; `detectSessionInUrl` fica desativado para evitar interpretação de credenciais em URLs.
- A renovação é iniciada ou interrompida conforme o app entra em primeiro plano ou sai dele.
- O projeto Supabase precisa aplicar RLS na tabela `app_backups`, permitindo que cada usuário autenticado anonimamente leia e altere somente registros associados ao próprio `user_id`.

## 4. Organização e separação de responsabilidades

O código foi dividido por responsabilidade:

- [Aplicativo.tsx](../Aplicativo.tsx): composição da navegação, eventos do aplicativo e fluxo das telas.
- [pontoEntrada.ts](../pontoEntrada.ts): registro do componente raiz no Expo.
- [codigo-fonte/funcionalidades/dados-aplicativo/](../codigo-fonte/funcionalidades/dados-aplicativo/): tipos, dados iniciais, persistência e contexto compartilhado.
- [codigo-fonte/funcionalidades/atividades/formatarDuracao.ts](../codigo-fonte/funcionalidades/atividades/formatarDuracao.ts): formatação da duração de construções.
- [codigo-fonte/servicos/backupSupabase.ts](../codigo-fonte/servicos/backupSupabase.ts): configuração HTTPS, sessão segura e operações remotas.
- [testes/](../testes/): testes unitários do serviço e testes de componentes da interface.

Essa separação evita que regras de persistência, segurança remota e formatação fiquem misturadas com toda a árvore visual.

## 5. Testes automatizados

Foram utilizados Jest 30, `jest-expo` e `@testing-library/react-native`.

### Teste de componentes

O arquivo [testes/Aplicativo.test.tsx](../testes/Aplicativo.test.tsx) cobre:

- navegação entre página inicial e tutoriais;
- migração de dados persistidos no formato antigo;
- criação e edição de categorias e recursos;
- exclusão de categorias e seus conteúdos associados;
- criação de atividades;
- desconto de estoque;
- coleta imediata de construções;
- adição manual de unidades ao estoque;
- backup e restauração, inclusive a confirmação de substituição dos dados locais;
- agendamento de notificações para construções temporizadas.

### Teste unitário do serviço

O arquivo [testes/backupSupabase.test.ts](../testes/backupSupabase.test.ts) cobre:

- ausência de configuração;
- reutilização do cliente Supabase;
- rejeição de URL HTTP;
- persistência da sessão no `expo-secure-store`;
- envio para usuário autenticado;
- criação de sessão anônima;
- falhas de sessão, autenticação e gravação;
- restauração válida;
- ausência de registro remoto;
- payloads remotos inválidos;
- bloqueio das operações na versão web.

### Arquivos e módulos testados

- `Aplicativo.tsx`;
- `codigo-fonte/funcionalidades/dados-aplicativo/ProvedorDadosAplicativo.tsx`;
- `codigo-fonte/funcionalidades/dados-aplicativo/dadosIniciais.ts`;
- `codigo-fonte/funcionalidades/atividades/formatarDuracao.ts`;
- `codigo-fonte/servicos/backupSupabase.ts`.

## 6. Resultado dos testes

Comando reproduzível:

```bash
npm run test:coverage -- --runInBand
```

Resultado da última execução:

- 2 suítes aprovadas;
- 23 testes aprovados;
- 0 testes reprovados;
- 77,46% de instruções;
- 78,61% de linhas;
- limiares configurados de 70% para instruções e linhas;
- o resultado passou no mesmo padrão dos últimos testes executados.

A cobertura é configurada em [jest.config.js](../jest.config.js), incluindo o componente principal e todos os arquivos TypeScript de `codigo-fonte`. Arquivos do diretório `testes` não contam como código de aplicação.

## 7. Lint e análise estática

O mecanismo utilizado é ESLint 9 com `eslint-config-expo/flat`, configurado em [eslint.config.js](../eslint.config.js).

Comandos:

```bash
npm run lint
npm exec tsc -- --noEmit
```

Na última execução:

- `npm run lint` passou sem erros;
- `npm exec tsc -- --noEmit` passou sem erros;
- o lint cobre o projeto, excluindo `node_modules` e relatórios de cobertura.

## 8. Como executar os testes e ferramentas de qualidade

Pré-requisitos:

```bash
npm install
```

Executar testes normalmente:

```bash
npm test -- --runInBand
```

Executar testes com relatório de cobertura:

```bash
npm run test:coverage -- --runInBand
```

Executar apenas o lint:

```bash
npm run lint
```

Executar a validação de tipos:

```bash
npm exec tsc -- --noEmit
```

Executar o aplicativo:

```bash
npx expo start --tunnel
```
