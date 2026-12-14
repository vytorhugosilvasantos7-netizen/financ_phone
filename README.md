# Meu Bolso

Site de gastos para iPhone, independente do FinanCerto, usando o mesmo projeto Supabase e contas do Supabase Authentication. Os gastos do Meu Bolso ficam em uma tabela separada; os gastos antigos não são importados.

## Preparar e publicar

1. No SQL Editor do projeto indicado em `public/config.js`, execute `supabase/migration.sql` e depois `supabase/upgrade-financeiro.sql`. Eles não são executados automaticamente. Para notificações, execute também `supabase/notificacoes.sql`.
2. No Supabase Authentication, ative o provedor de e-mail, a confirmação de e-mail, senha mínima de 12 caracteres e os limites de frequência adequados ao projeto. Ative a proteção contra senhas comprometidas, se disponível no plano. O formulário exige 12 caracteres nos novos cadastros, mas a regra também precisa ser configurada no servidor. Confirme o cadastro antes de entrar.
3. Na Vercel, use esta pasta como raiz do projeto; `vercel.json` publica somente `public`. Em outra hospedagem, publique apenas o conteúdo de `public`, nunca a pasta `supabase`. Use HTTPS e configure a origem publicada em Authentication → URL Configuration. A chave em `public/config.js` deve ser somente a chave pública, nunca a chave `service_role`. A política de segurança em `public/index.html` e `vercel.json` permite a conexão apenas com o projeto configurado; ajuste ambas caso o projeto mude.
4. No Safari do iPhone, abra o endereço, entre com internet e aguarde o carregamento inicial. Em Compartilhar, escolha **Adicionar à Tela de Início**. Abra o ícone criado e espere o site carregar online antes de testá-lo sem internet.
5. Teste com duas contas se cada uma acessa apenas os próprios gastos e se a fila offline sincroniza ao voltar a conexão.

## Offline e privacidade

Depois de abrir o site online e entrar, movimentações, categorias e limites alterados sem conexão são guardados no armazenamento local e enviados ao retornar a conexão, enquanto o site estiver aberto ou for reaberto. Use **Sincronizar** para tentar novamente. Se o servidor recebeu uma alteração mas a resposta se perdeu, a repetição usa o mesmo identificador e versão para não duplicar o registro. O site mostra alterações aguardando envio e erros de sincronização.

Receitas e gastos afetam o saldo do mês selecionado; esse saldo é a diferença entre as movimentações registradas naquele mês, não o saldo de uma conta bancária. Os relatórios e limites consideram apenas os gastos desse mês. Limites são configurados por mês, com valor geral e por categoria; zero remove o limite.

Alterações concorrentes ao mesmo registro ou às configurações inteiras usam a versão com data de alteração mais recente, calculada no aparelho. Mantenha os relógios corretos: se dois aparelhos editarem offline os mesmos dados, uma das versões poderá ser substituída. O site informa quando o servidor recusa uma versão mais antiga. Exclusões são sincronizadas como registros marcados como excluídos, não como apagamento definitivo.

O primeiro acesso e o login exigem internet. Não há garantia de sincronização em segundo plano quando o site está fechado: abra o site novamente com conexão. A sessão, os gastos em cache e os gastos pendentes ficam armazenados no navegador; bloquear o iPhone ajuda a protegê-los. Limpar os dados do site, usar navegação privada ou o iOS remover dados locais pode apagar gastos ainda não sincronizados. Não saia da conta nem limpe os dados antes de conferir a sincronização. O botão Sair exige conexão e não permite sair com gastos pendentes.

Se a sessão expirar sem conexão, ainda é possível registrar gastos no aparelho; a sincronização depende de renovar a sessão quando houver conexão. Em caso de erro de autenticação, use **Reconectar minha conta** com a senha da mesma conta, sem apagar os gastos pendentes.

O acesso offline depende de HTTPS, service worker e armazenamento local disponíveis no Safari/iOS, e de o carregamento inicial ter sido concluído. Não há garantia de funcionamento em versões ou configurações que bloqueiem esses recursos. O uso de orientação horizontal também é permitido.

## Apple Pay e Toque Atrás

Na seção **Atalhos e Apple Pay**, crie uma chave secreta e siga os passos para montar a automação da Carteira no app Atalhos. Escolha um cartão usado apenas em compras em reais: o fluxo não identifica nem converte moedas. Configure o estabelecimento e o valor a partir dos detalhes da transação e as perguntas de entrada quando faltarem dados; a categoria enviada é **Outros**. Sem a configuração manual no iPhone, nenhum gasto será registrado automaticamente.

O acionador da Carteira depende do modelo, iOS e transação. Não há garantia de disparo em compras online, e o iPhone pode não informar os detalhes esperados. A data enviada é a da execução da automação. A aproximação não prova que o pagamento foi aprovado: confira e corrija compras recusadas, canceladas, estornadas ou em duplicidade. Teste o valor e os centavos em uma compra presencial pequena antes de confiar no registro.

Na mesma seção, é possível montar um atalho para **Toque Atrás**. Os dois usam a mesma chave, que permite adicionar gastos à conta; não compartilhe a chave nem os atalhos. O banco guarda apenas o hash; criar outra chave revoga a anterior, exigindo atualizar todos os atalhos que a usavam. O botão Revogar desativa o acesso.

O atalho envia os dados diretamente ao Supabase e precisa de internet; sem ela, use o formulário do site. O iOS não permite que o site configure o gesto automaticamente. A disponibilidade depende do modelo e da versão do iOS. Se não houver confirmação do servidor, consulte os gastos antes de repetir o atalho, pois a primeira tentativa pode ter sido salva.

## Lembretes por Web Push

Este recurso não funciona apenas com a publicação dos arquivos: é necessário configurar e executar o serviço abaixo. No iPhone, requer iOS 16.4 ou posterior, site em HTTPS adicionado à Tela de Início, abertura pelo ícone e permissão explícita para notificações. Cada pessoa ativa ou desativa os lembretes no próprio aparelho. Ao sair da conta pelo site, a inscrição deste navegador é removida.

O serviço agenda um lembrete por dia a partir das 20h no fuso `America/Sao_Paulo`. Também envia um aviso genérico por mês para cada limite ultrapassado, após as alterações chegarem ao servidor. O agendador sugerido verifica a fila a cada cinco minutos; a entrega pode atrasar ou falhar e não é garantida. Se um limite voltar a ser ultrapassado no mesmo mês, não é enviado outro aviso para o mesmo limite. Alterações ainda offline não geram avisos no servidor. As notificações não mostram valores.

1. Instale o Deno e a CLI do Supabase. Na pasta `supabase/functions/mobile-reminders`, execute `deno run --config deno.json gerar-chaves.ts`. Guarde a saída em local privado; nunca a envie a terceiros nem a adicione ao projeto. Use apenas a **chave pública** em `public/config.js`, no campo `vapidPublicKey`. A chave privada e o segredo do agendador não pertencem ao navegador.
2. Configure os segredos da função no Supabase: `MOBILE_VAPID_KEYS` com o JSON completo gerado, `MOBILE_CRON_SECRET` com o segredo gerado e `MOBILE_VAPID_CONTACT` com um contato no formato `mailto:...`. Por exemplo, use `supabase secrets set --env-file <arquivo-privado>` em um arquivo fora da pasta publicada. A função usa também `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` disponibilizadas pelo ambiente de funções do Supabase. Nunca coloque a chave de serviço em `public/config.js`.
3. Com a CLI vinculada ao projeto, publique a função usando `supabase functions deploy mobile-reminders --no-verify-jwt`. A verificação JWT é desativada somente para esta função: ela exige o cabeçalho secreto `x-mobile-cron-secret` e usa funções de banco concedidas apenas ao papel de serviço. Proteja e troque o segredo se houver suspeita de exposição.
4. Ative as extensões `pg_cron` e `pg_net` e use o Vault do Supabase para guardar a URL do projeto como `meu_bolso_project_url` e o mesmo segredo como `meu_bolso_cron_secret`. Não coloque os valores reais no código-fonte. No SQL Editor, agende uma única chamada:

   ```sql
   select cron.schedule('meu-bolso-lembretes', '*/5 * * * *', $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'meu_bolso_project_url') || '/functions/v1/mobile-reminders',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'x-mobile-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'meu_bolso_cron_secret')
       ),
       body := '{}'::jsonb
     );
   $$);
   ```

5. Publique o site novamente com a chave pública, abra-o pela Tela de Início, entre e toque em **Ativar lembretes**. Teste o envio em um iPhone real e monitore os registros da função e do agendador. A configuração não é validada apenas pelo botão de ativação.

Ao alterar arquivos em `public`, inclusive a chave pública, mude o valor de `CACHE` em `public/service-worker.js` antes de publicar. O novo cache só assume o controle quando as páginas antigas do site forem fechadas; reabra o site online para receber a atualização.

## Segurança e publicação

As tabelas têm RLS para isolar contas; as funções de atalho usam chaves aleatórias, armazenadas em hash e revogáveis. `vercel.json` define cabeçalhos adicionais para a Vercel; em outra hospedagem, configure os mesmos cabeçalhos no servidor. A CSP limita scripts e conexões, mas não substitui HTTPS, configuração correta do Supabase, atualizações e testes. Nunca exponha a chave privada VAPID, chave de serviço, segredo do agendador ou chave pessoal do atalho.

Os dados e a sessão ficam no armazenamento do navegador sem criptografia específica deste aplicativo. Não prometa proteção absoluta nem disponibilidade permanente. A política de privacidade definitiva ainda depende das informações do responsável, das práticas reais de retenção e exclusão e de revisão apropriada antes da publicação.
