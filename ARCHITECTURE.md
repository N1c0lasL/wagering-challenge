# Arquitetura — Distributed Wagering Processor

## 1. Visão geral

O Distributed Wagering Processor é um serviço financeiro desenvolvido para processar transações de apostas recebidas de múltiplos provedores de jogos.

O sistema tem como principais objetivos garantir a correção financeira, a idempotência persistente, o controle de concorrência e a consistência entre os saldos das carteiras e o ledger de transações.

A arquitetura adota uma abordagem em camadas, separando a entrada de requisições, os casos de uso, as regras de negócio e os detalhes de infraestrutura.

## 2. Organização arquitetural

O projeto é organizado em camadas com responsabilidades distintas:

```text
src/
├── api/
│   ├── controllers/
│   ├── dto/
│   ├── guards/
│   ├── filters/
│   └── health/
│
├── application/
│   ├── commands/
│   ├── queries/
│   └── use-cases/
│
├── domain/
│   ├── entities/
│   ├── value-objects/
│   └── rules/
│
└── infrastructure/
    ├── database/
    ├── migrations/
    └── repositories/
```

A estrutura acima representa as responsabilidades arquiteturais. Os nomes e a organização dos arquivos podem variar conforme a implementação atual.

### Camada de API

Responsável por receber requisições HTTP, validar os dados de entrada e disponibilizar as funcionalidades da aplicação por meio dos controllers.

Essa camada não deve conter regras financeiras de negócio nem gerenciar diretamente as transações do banco de dados.

### Camada de Aplicação

Coordena os casos de uso e define a sequência de operações necessárias para processar uma transação financeira.

Conecta o comportamento do domínio aos detalhes de infraestrutura por meio de serviços e repositórios.

### Camada de Domínio

Contém as principais regras de negócio e invariantes financeiras.

Entre seus componentes estão:

- `Money`
- `Wallet`
- `WagerTransaction`
- `WalletLedgerEntry`

Esses componentes são responsáveis por preservar a precisão monetária e controlar as transições válidas das transações.

### Camada de Infraestrutura

Implementa os mecanismos de persistência e os detalhes específicos do banco de dados.

Contém configurações de banco, migrations e implementações de repositórios.

Os detalhes de infraestrutura devem permanecer isolados do modelo de domínio sempre que possível.

## 3. Correção financeira

As operações financeiras devem preservar as seguintes invariantes:

- O saldo de uma carteira nunca pode ficar negativo.
- Uma transação não pode debitar ou creditar uma carteira mais de uma vez.
- Toda operação que altera o saldo deve gerar um registro auditável no ledger.
- O saldo da carteira deve permanecer consistente com o ledger.
- Estornos devem referenciar transações válidas e não podem ser aplicados mais de uma vez.

O modelo de domínio encapsula essas regras, evitando depender exclusivamente das validações realizadas pela API.

## 4. Representação monetária

O objeto de valor `Money` é utilizado para representar valores monetários.

O tipo `number` do JavaScript não é adequado para cálculos financeiros, pois utiliza representação de ponto flutuante binária, podendo introduzir erros de precisão.

A implementação utiliza aritmética decimal para preservar a precisão dos valores monetários.

Nas fronteiras da aplicação, os valores devem seguir um formato decimal consistente, preferencialmente utilizando strings na serialização.

Essa abordagem evita erros de arredondamento decorrentes de operações com ponto flutuante.

## 5. Processamento de transações e concorrência

Múltiplas requisições podem tentar modificar a mesma carteira simultaneamente.

Para evitar condições de corrida e atualizações perdidas, as operações financeiras devem ser executadas dentro de transações do banco de dados.

A implementação atual utiliza transações no PostgreSQL e bloqueio de linhas para coordenar modificações concorrentes nas carteiras.

O fluxo esperado de processamento é:

1. Validar a operação recebida.
2. Verificar se a operação já foi processada.
3. Resolver a transação de referência, quando necessário.
4. Bloquear a carteira afetada.
5. Aplicar a operação de domínio.
6. Persistir a transação e o lançamento no ledger.
7. Confirmar a transação no banco de dados.

A transação do banco garante que as alterações financeiras relacionadas sejam persistidas de forma atômica.

Caso uma operação falhe antes da confirmação, suas alterações devem ser revertidas.

## 6. Idempotência

O sistema deve ser capaz de lidar com entregas duplicadas.

A idempotência é persistida no banco de dados, em vez de ser mantida apenas na memória da aplicação.

A identidade da transação e seu conteúdo são utilizados para distinguir:

- Uma repetição válida de uma operação já processada.
- Uma requisição conflitante que reutiliza a mesma identidade com um conteúdo diferente.

Uma requisição repetida não deve gerar um novo débito, crédito ou lançamento no ledger.

A idempotência persistente também permite que o sistema continue correto após reinicializações da aplicação ou execução em múltiplas instâncias.

## 7. Ledger da carteira

O ledger da carteira fornece um registro auditável das alterações de saldo.

Cada transação que altera o saldo gera um lançamento contendo informações como:

- Identificador da carteira.
- Identificador da transação.
- Direção do lançamento: débito ou crédito.
- Valor monetário.
- Saldo anterior à operação.
- Saldo posterior à operação.
- Data e hora de criação.

Os lançamentos do ledger devem ser imutáveis após sua criação.

O ledger é uma fonte importante para auditoria financeira e reconciliação de saldos.

## 8. Persistência e ORM

O projeto utiliza PostgreSQL como banco de dados relacional.

O MikroORM é utilizado como camada de persistência, oferecendo mapeamento de entidades e gerenciamento de transações.

O PostgreSQL foi escolhido por oferecer recursos importantes para esse domínio:

- Transações ACID.
- Restrições relacionais.
- Restrições de unicidade para idempotência.
- Bloqueio de linhas.
- Persistência consistente entre saldo e ledger.

O ORM simplifica a persistência, mas as garantias críticas de concorrência e correção financeira também devem ser protegidas no nível do banco de dados.

## 9. Autenticação

A autenticação foi mantida fora do escopo principal de processamento financeiro.

A implementação atual disponibiliza um ponto de extensão por meio de um guard sem autenticação efetiva.

Essa decisão mantém a estrutura preparada para integrar um provedor externo de identidade, sem implementar gerenciamento próprio de senhas.

Em uma implementação voltada à produção, seria preferível utilizar um provedor externo, como Keycloak ou outro Identity Provider compatível com OIDC.

A ausência de autenticação completa não elimina a necessidade de validar a identidade do provedor e os dados da transação no domínio.

## 10. Mensageria e processamento distribuído

O desafio estabelece um modelo de entrega *at-least-once*, no qual mensagens podem ser duplicadas, entregues fora de ordem ou processadas simultaneamente.

A arquitetura deve, portanto, permitir:

- Deduplicação persistente de mensagens.
- Repetição segura de transações.
- Validação de transações de referência.
- Recuperação após falhas do processo.
- Publicação confiável de eventos de integração.

A evolução recomendada é a implementação dos padrões Inbox e Transactional Outbox.

O Inbox registraria as mensagens recebidas e impediria o processamento duplicado.

O Outbox persistiria os eventos de integração na mesma transação do banco de dados que realiza as alterações financeiras. Um publicador separado seria responsável por enviar esses eventos ao sistema de mensageria.

Essa abordagem evita publicar eventos antes da confirmação da transação financeira correspondente.

**Status da implementação:** o repositório atual ainda não possui o fluxo completo de processamento com SQS, Inbox e Outbox. Esses componentes estão documentados como evoluções arquiteturais, e não como funcionalidades concluídas.

## 11. Tratamento de falhas e recuperação

O sistema deve permanecer consistente mesmo quando ocorrerem falhas durante o processamento.

Os principais princípios de recuperação são:

- As alterações no banco devem ser atômicas.
- Transações com falha não devem deixar atualizações financeiras parciais.
- Requisições duplicadas devem poder ser repetidas com segurança.
- A publicação de eventos externos não deve depender de uma transação ainda não confirmada.
- Falhas temporárias de infraestrutura devem ser tratadas por tentativas controladas.

No processamento assíncrono, políticas de retry, tratamento de mensagens em dead-letter e encerramento gracioso devem fazer parte da camada de mensageria.

## 12. Observabilidade

A aplicação possui suporte a health checks e logging.

A observabilidade deve auxiliar no diagnóstico de:

- Falhas no processamento de transações.
- Problemas de conexão com o banco.
- Conflitos de idempotência.
- Referências de transações inválidas.
- Problemas de concorrência.

Métricas devem ser utilizadas para acompanhar o volume de processamento, as falhas e a saúde da infraestrutura conforme o fluxo de processamento assíncrono evoluir.

## 13. Trade-offs e limitações

A implementação atual prioriza a correção financeira e a consistência do banco de dados, sem concluir ainda todos os componentes de processamento distribuído.

Os principais trade-offs são:

- Transações PostgreSQL oferecem consistência forte, mas exigem cuidado com contenção de locks.
- O bloqueio de linhas protege as atualizações de carteira, mas pode reduzir a vazão em carteiras com muitas operações concorrentes.
- A aritmética decimal melhora a precisão financeira, mas exige consistência na serialização e persistência dos valores.
- A idempotência persistente aumenta a confiabilidade, mas exige armazenamento e restrições de unicidade adequadas.
- A autenticação permanece como ponto de extensão, sem integração completa com um provedor externo de identidade.
- O fluxo completo de SQS, Inbox e Outbox ainda é uma evolução planejada.

Essas limitações são documentadas para deixar explícitos o estado atual da implementação e os próximos passos.

## 14. Conclusão

A arquitetura separa as regras de negócio dos detalhes de entrada e persistência, priorizando as invariantes necessárias para um sistema financeiro.

O principal objetivo é garantir que mensagens duplicadas, requisições concorrentes e falhas não comprometam os saldos das carteiras ou o histórico das transações.

A arquitetura permite evoluir para um processamento distribuído assíncrono, preservando a correção financeira estabelecida pelo domínio e pelo banco de dados.
