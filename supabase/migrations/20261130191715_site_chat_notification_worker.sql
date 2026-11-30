select cron.schedule('jmb-site-chat-notifications','* * * * *',$job$
 select net.http_post(
 url:='https://jtrgjlnuoduhxwfqsgap.supabase.co/functions/v1/jmb-site-chat',
 headers:=jsonb_build_object('Content-Type','application/json','x-jmb-worker',(select decrypted_secret from vault.decrypted_secrets where name='jmb_notification_worker_key')),
 body:='{"action":"worker"}'::jsonb,timeout_milliseconds:=60000
 );
$job$);