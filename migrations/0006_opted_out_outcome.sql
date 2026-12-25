-- A STOP now saves its outcome, and a chat that was never sent a message has no first message
-- (section 10.7). These lines bring older chats in line; a booking confirmed before STOP is kept.
update conversations set outcome = 'opted_out' where state = 'opted_out' and outcome is null;
update conversations set first_message_at = null where state = 'opted_out' and last_seq = 0;
