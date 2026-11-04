<script lang="ts">
  import {
    Alert,
    Combobox,
    Field,
    FileButton,
    OtpInput,
    Progress,
    RadioGroup,
    Select,
    Stepper,
    Switch,
    Textarea,
    TimeInput,
  } from '../../src';

  let { otpError = '' }: { otpError?: string } = $props();
  let code = $state('');
  let completed = $state('');
  let type = $state('cafe');
  let stateCode = $state('');
  let zone = $state('Asia/Kolkata');
  let about = $state('');
  let gst = $state(false);
  let opens = $state('09:30');
  let selected = $state('');
  let fileName = $state('');
</script>

<form>
  <Field.Root>
    <Field.Label>Verification code</Field.Label>
    <OtpInput bind:value={code} onComplete={(v) => (completed = v)} />
    <Field.Description>It expires in 5 minutes.</Field.Description>
    <Field.Error message={otpError} />
  </Field.Root>

  <Field.Root>
    <Field.Label>Business type</Field.Label>
    <RadioGroup
      variant="card"
      bind:value={type}
      options={[
        { value: 'restaurant', label: 'Restaurant', description: 'Dine-in and takeaway' },
        { value: 'cafe', label: 'Cafe' },
        { value: 'bar', label: 'Bar', disabled: true },
      ]}
    />
  </Field.Root>

  <Field.Root>
    <Field.Label>State</Field.Label>
    <Select
      bind:value={stateCode}
      options={[
        { value: '29', label: 'Karnataka' },
        { value: '27', label: 'Maharashtra' },
      ]}
      placeholder="Choose a state…"
    />
  </Field.Root>

  <Field.Root>
    <Field.Label>Time zone</Field.Label>
    <Combobox
      bind:value={zone}
      options={[
        { value: 'Asia/Kolkata', label: 'Asia/Kolkata' },
        { value: 'Europe/London', label: 'Europe/London' },
      ]}
    />
  </Field.Root>

  <Field.Root>
    <Field.Label>Description</Field.Label>
    <Textarea bind:value={about} maxlength={20} />
  </Field.Root>

  <Field.Root orientation="horizontal">
    <Switch bind:checked={gst} />
    <Field.Label>Collect GST</Field.Label>
  </Field.Root>

  <Field.Root>
    <Field.Label>Opens at</Field.Label>
    <TimeInput bind:value={opens} />
  </Field.Root>

  <FileButton accept=".csv" onSelect={(files) => (fileName = files[0]?.name ?? '')}>
    Upload a .csv file
  </FileButton>
  <output data-testid="file">{fileName}</output>
  <FileButton accept="image/*" capture="environment" onSelect={() => {}}>Take photo</FileButton>

  <Progress value={2} max={6} label="Setup progress" valueText="2 of 6 steps done" />
  <Alert tone="destructive">That code has expired.</Alert>

  <Stepper
    label="Setup steps"
    onSelect={(id) => (selected = id)}
    steps={[
      { id: 'essentials', label: 'Essentials', state: 'done', summary: 'Cafe in Pune' },
      { id: 'catalog', label: 'Menu', state: 'skipped' },
      { id: 'payment', label: 'Payments & tax', state: 'current' },
      { id: 'launch', label: 'Review & launch', state: 'upcoming' },
    ]}
  />

  <output data-testid="values"
    >{code}|{completed}|{type}|{stateCode}|{zone}|{about}|{gst}|{opens}|{selected}</output
  >
</form>
