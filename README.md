
# Distributed Wagering Processor

> Serviço financeiro desenvolvido como solução para o Technical Challenge da Jungle Gaming.

## Sobre o projeto

O Distributed Wagering Processor é um serviço backend desenvolvido para processar transações financeiras de apostas, considerando cenários de concorrência, duplicidade de requisições e consistência dos dados.

O projeto foi construído com foco em regras de negócio explícitas, precisão monetária e integridade financeira, buscando garantir que operações como apostas, ganhos e estornos sejam processadas de forma segura.

Mais do que implementar endpoints, o objetivo é aplicar conceitos de engenharia de software para lidar com problemas comuns em sistemas financeiros distribuídos.

## Objetivos técnicos

A solução busca atender aos principais desafios propostos:

- Evitar débitos e créditos duplicados;
- Garantir idempotência persistente;
- Impedir que uma carteira apresente saldo negativo;
- Manter consistência entre saldo e ledger;
- Controlar operações concorrentes sobre a mesma carteira;
- Registrar transações de forma auditável;
- Permitir reconciliação entre o saldo armazenado e os lançamentos financeiros.

## Tecnologias utilizadas

- **Bun** — runtime e gerenciamento de dependências;
- **TypeScript** — linguagem com tipagem estrita;
- **NestJS** — framework para construção da API;
- **PostgreSQL** — banco de dados relacional;
- **MikroORM** — mapeamento e gerenciamento de persistência;
- **Decimal.js** — operações monetárias com precisão decimal;
- **Docker Compose** — ambiente local de desenvolvimento;
- **Jest** — testes automatizados;
- **Prometheus Client** — métricas da aplicação.

## Arquitetura

O projeto está organizado em camadas, separando regras de negócio, casos de uso, interface HTTP e infraestrutura.

```text
src/
├── api/
│   ├── controllers
│   ├── dto
│   ├── guards
│   ├── filters
│   └── metrics
│
├── application/
│   ├── create-wallet.ts
│   ├── process-wager-transaction.ts
│   └── wagering-queries.ts
│
├── domain/
│   ├── money.ts
│   ├── wallet.ts
│   ├── wager-transaction.ts
│   └── wallet-ledger-entry.ts
│
└── infrastructure/
    ├── database.ts
    ├── migrations/
    └── wagering-repository.ts
```

### Domain

Contém as regras e invariantes do negócio.

As principais entidades e objetos de domínio são:

- `Money`: representa valores monetários de forma imutável;
- `Wallet`: controla o saldo e as movimentações da carteira;
- `WagerTransaction`: representa uma operação de aposta;
- `WalletLedgerEntry`: registra movimentações financeiras de forma auditável.

### Application

Contém os casos de uso responsáveis por coordenar as operações.

O processamento de uma transação reúne validações, aplicação das regras de negócio e persistência dos dados.

### Infrastructure

Responsável pela comunicação com o PostgreSQL, execução de consultas e controle transacional.

### API

Expõe os endpoints HTTP, valida os contratos de entrada e traduz os resultados da aplicação em respostas apropriadas.

## Decisões técnicas

### Precisão monetária

Valores financeiros são recebidos e serializados como strings decimais, evitando o uso de `number` para representar dinheiro.

O objeto `Money` utiliza operações decimais precisas e mantém a moeda associada ao valor.

Exemplo:

```json
{
  "amount": "25.00",
  "currency": "BRL"
}
```

### Idempotência

Cada operação possui uma chave de idempotência persistida no PostgreSQL.

O sistema também calcula um hash do payload de negócio para identificar tentativas de reutilização da mesma chave com dados diferentes.

Uma requisição repetida com o mesmo conteúdo retorna o resultado original, enquanto uma chave reutilizada com outro payload gera conflito.

### Controle de concorrência

O processamento utiliza transações SQL e bloqueio da linha da carteira com `SELECT ... FOR UPDATE`.

Essa estratégia serializa operações concorrentes sobre a mesma wallet, permitindo que carteiras diferentes continuem sendo processadas em paralelo.

### Ledger financeiro

Cada movimentação que altera o saldo gera um lançamento correspondente no ledger.

Os lançamentos registram:

- Direção da movimentação;
- Valor;
- Saldo anterior;
- Saldo posterior;
- Carteira e transação relacionadas.

O banco possui constraints para validar a aritmética dos lançamentos e mecanismos que impedem alterações ou exclusões do ledger.

### Reconciliação

Foi implementado um endpoint para comparar o saldo materializado da carteira com o saldo reconstruído a partir dos lançamentos.

Divergências são reportadas e registradas, sem correção silenciosa dos dados.

## Operações suportadas

| Operação | Comportamento |
|---|---|
| `BET` | Debita o saldo da carteira |
| `WIN` | Credita o saldo |
| `LOSS` | Registra o resultado sem movimentação financeira |
| `REFUND` | Reverte uma aposta processada |
| `ROLLBACK` | Reverte uma transação elegível |

As operações de reversão validam a transação de referência e impedem que a mesma operação seja revertida indevidamente.

## API

### Carteiras

| Método | Endpoint | Descrição |
|---|---|---|
| POST | `/wallets` | Cria uma carteira |
| GET | `/wallets/:walletId` | Consulta uma carteira |
| GET | `/wallets/:walletId/ledger` | Consulta o extrato |
| POST | `/wallets/:walletId/reconciliation` | Reconcilia o saldo |

### Transações

| Método | Endpoint | Descrição |
|---|---|---|
| POST | `/wagering/transactions` | Processa uma transação |
| GET | `/wagering/transactions/:transactionId` | Consulta uma transação |
| GET | `/providers/:providerId/wagering/transactions/:externalTransactionId` | Consulta por identificador externo |

### Health checks

- `GET /health/live`
- `GET /health/ready`

## Como executar

### Pré-requisitos

- Bun 1.x
- Docker
- Docker Compose

### 1. Clonar o repositório

```bash
git clone https://github.com/N1c0lasL/wagering-challenge.git
cd wagering-challenge
```

### 2. Instalar as dependências

```bash
bun install
```

### 3. Iniciar o PostgreSQL

```bash
docker compose up -d postgres
```

### 4. Configurar as variáveis de ambiente

Configure a conexão com o PostgreSQL conforme as variáveis utilizadas pela aplicação.

### 5. Executar as migrations

Utilize o comando de migration configurado no projeto para criar o schema do banco.

### 6. Iniciar a aplicação

```bash
bun run start:dev
```

> Consulte os scripts disponíveis no `package.json` caso algum comando tenha sido personalizado.

## Testes

O projeto possui testes unitários e de integração para validar regras de domínio e comportamento da aplicação.

Para executar os testes:

```bash
bun test
```

Os testes de integração dependem de um PostgreSQL disponível.

## Status do desenvolvimento

O projeto está em desenvolvimento e possui uma implementação funcional da base de processamento financeiro.

Funcionalidades implementadas incluem:

- Modelagem de domínio;
- Criação e consulta de carteiras;
- Processamento de transações;
- Idempotência persistente;
- Controle de concorrência no PostgreSQL;
- Ledger financeiro;
- Reconciliação;
- Métricas e health checks;
- Testes de domínio e integração.

**Próximos passos:** ampliar a integração com mensageria distribuída, implementar o fluxo de Inbox/Outbox e aprofundar os testes de recuperação após falhas e execução com múltiplas instâncias.

## Aprendizados

Este projeto foi uma oportunidade de aprofundar conhecimentos em:

- Modelagem de domínio e invariantes;
- Precisão monetária;
- Transações e locks no PostgreSQL;
- Idempotência;
- Consistência de dados;
- Arquitetura backend;
- Testes de integração;
- Observabilidade.

---

Desenvolvido por **Nicolas**.