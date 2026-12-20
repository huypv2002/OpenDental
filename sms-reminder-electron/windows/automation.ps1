﻿# Native Windows UI Automation adapter. One JSON request on stdin, JSON-lines on stdout.
# Patient data is never interpolated into executable PowerShell or command arguments.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LukNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr info);
}
'@
# UIA rectangles are physical pixels; coordinate fallbacks must use the same space.
try {[void][LukNative]::SetThreadDpiAwarenessContext([IntPtr](-4))} catch {[void][LukNative]::SetProcessDPIAware()}
. (Join-Path $PSScriptRoot 'phone-link-policy.ps1')
$AE = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$TrueCondition = [System.Windows.Automation.Condition]::TrueCondition
$ButtonType = [System.Windows.Automation.ControlType]::Button
$EditType = [System.Windows.Automation.ControlType]::Edit
function Trace([string]$Message) { [Console]::Out.WriteLine((@{type='trace';message=$Message} | ConvertTo-Json -Compress)) }
function Windows([string]$Pattern) {
  @($AE::RootElement.FindAll($Scope::Children,$TrueCondition) | Where-Object {
    $_.Current.Name -match $Pattern -and $_.Current.BoundingRectangle.Width -gt 260 -and $_.Current.BoundingRectangle.Height -gt 220
  } | Sort-Object @{Expression={$_.Current.BoundingRectangle.Width * $_.Current.BoundingRectangle.Height};Descending=$true})
}
function Wait-Window([string]$Pattern, [int]$Seconds=15) {
  $until = [DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    $items = @(Windows $Pattern)
    if ($items.Count -gt 0) { return $items[0] }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $until)
  throw 'Could not find the application window. Keep it signed in on an unlocked desktop.'
}
function Foreground($Window, [switch]$WaitForRecall) {
  $handle = [IntPtr]$Window.Current.NativeWindowHandle
  [void][LukNative]::ShowWindow($handle,9)
  [void][LukNative]::SetForegroundWindow($handle)
  try { $Window.SetFocus() } catch {}
  if ($WaitForRecall) {
    Wait-RecallFocus $Window 'opening Phone Link'
    return
  }
  if ($script:manualDraftActive) {
    Wait-RecallFocus $Window 'opening the manual draft'
  } else {
    Start-Sleep -Milliseconds 250
    Assert-Focus $Window
  }
}
function Test-AppFocus($Window) {
  if ($script:bookingConfirmationActive) {
    $handle=[IntPtr]$Window.Current.NativeWindowHandle
    if ($handle -ne [IntPtr]::Zero -and [LukNative]::GetForegroundWindow() -ne $handle) {return $false}
  }
  $focus = $AE::FocusedElement
  return $null -ne $focus -and $focus.Current.ProcessId -eq $Window.Current.ProcessId
}
function Assert-Focus($Window) {
  if (-not (Test-AppFocus $Window)) { throw 'Focus moved outside the target app. Automation stopped.' }
}
function Wait-RecallFocus($Window, [string]$Stage) {
  # UIA focus may lag shell activation or be unavailable while the UI changes.
  $timer = [Diagnostics.Stopwatch]::StartNew()
  do {
    try {
      if (Test-AppFocus $Window) {return}
    } catch [System.Windows.Automation.ElementNotAvailableException] {}
    Start-Sleep -Milliseconds 150
  } while ($timer.ElapsedMilliseconds -lt 3000)
  throw "Could not verify Phone Link focus while ${Stage}. No Send pressed."
}
function Keys($Window,[string]$Keys,[int]$Delay=180) {
  Assert-Focus $Window
  [System.Windows.Forms.SendKeys]::SendWait($Keys)
  Start-Sleep -Milliseconds $Delay
}
function Click-Element($Element, $FocusWindow) {
  $rect = $Element.Current.BoundingRectangle
  if ($rect.IsEmpty -or $rect.Width -le 0) { throw 'The target control is not visible.' }
  if ($null -ne $FocusWindow) {Assert-Focus $FocusWindow}
  [void][LukNative]::SetCursorPos([int]($rect.Left + $rect.Width/2),[int]($rect.Top + $rect.Height/2))
  [LukNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  [LukNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 160
}
function Elements($Window) { @($Window.FindAll($Scope::Descendants,$TrueCondition)) }
function Value($Element) {
  try {
    $pattern = $Element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    return [string]$pattern.Current.Value
  } catch {
    try {
      $pattern = $Element.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
      return [string]$pattern.DocumentRange.GetText(-1)
    } catch {
      try { return [string]$Element.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern).Current.Value } catch {return ''}
    }
  }
}
function Clipboard-Text([string]$Text) {
  for ($i=0; $i -lt 5; $i++) {
    try {
      [System.Windows.Forms.Clipboard]::SetText($Text)
      if ([System.Windows.Forms.Clipboard]::GetText() -ceq $Text) {return}
    } catch {}
    Start-Sleep -Milliseconds 180
  }
  throw 'Could not verify clipboard contents.'
}
function Paste($Window,[string]$Text,[bool]$Clear=$true) {
  if ($Clear) {Keys $Window '^a'; Keys $Window '{BACKSPACE}'}
  Clipboard-Text $Text
  Keys $Window '^v' 350
}
function In-ComposePane($Window,$Element) {
  $w=$Window.Current.BoundingRectangle;$r=$Element.Current.BoundingRectangle
  return -not $Element.Current.IsOffscreen -and $Element.Current.IsEnabled -and (($r.Left+$r.Right)/2) -ge ($w.Left+$w.Width*0.42) -and $r.Right -ge ($w.Left+$w.Width*0.50) -and (($r.Top+$r.Bottom)/2) -ge ($w.Top+$w.Height*0.60) -and $r.Bottom -ge ($w.Top+$w.Height*0.68) -and $r.Width -ge [Math]::Min(220,$w.Width*0.12)
}
function Is-MessageInput($Window,$Element) {
  if ($null -eq $Element) {return $false}
  try {
    $c=$Element.Current;$r=$c.BoundingRectangle;$w=$Window.Current.BoundingRectangle
    return Test-LukMessageInput $w $r $c.AutomationId $c.Name $c.ControlType.ProgrammaticName $c.IsOffscreen $c.IsEnabled
  } catch {return $false}
}
function Focus-MessageInput($Window,$Element) {
  # TextBox bounds include emoji/GIF/attachment controls. Prefer UIA SetFocus,
  # then click the left text area rather than the center of the entire bounds.
  try {$Element.SetFocus();Start-Sleep -Milliseconds 180} catch {}
  $focus=$AE::FocusedElement
  if (Is-MessageInput $Window $focus) {Assert-Focus $Window;return $focus}
  $r=$Element.Current.BoundingRectangle
  Assert-Focus $Window
  [void][LukNative]::SetCursorPos([int]($r.Left+[Math]::Min(80,$r.Width*0.20)),[int]($r.Top+$r.Height/2))
  [LukNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  [LukNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 180
  $focus=$AE::FocusedElement
  if (Is-MessageInput $Window $focus) {Assert-Focus $Window;return $focus}
  return $null
}
function Compose-Controls($Window) {
  $w=$Window.Current.BoundingRectangle
  $scored=@(Elements $Window | ForEach-Object {
    try {
      $e=$_;$c=$e.Current;$r=$c.BoundingRectangle
      if (($script:manualDraftActive -and $c.AutomationId -eq 'InputTextBox' -and
           (Is-MessageInput $Window $e)) -or (In-ComposePane $Window $e)) {
        $knownInput=$c.AutomationId -eq 'InputTextBox';$score=0
        if ($knownInput -or $c.Name -notmatch '(?i)Search|New message|Recipient|Conversation|Notification|Zalo|Connected|Motorola|Battery|Mute|Calls|Photos|Tìm kiếm') {
          if ($knownInput) {$score+=280}
          if ($c.ClassName -eq 'TextBox') {$score+=40}
          if ($c.Name -match '(?i)^(Send a message|Type a message|Nhập tin nhắn|Tin nhắn)$') {$score+=120}
          if ($c.Name -match '(?i)^(Send a message|Type a message)') {$score+=100}
          if ($c.Name -match '(?i)Send a message|Type a message|Write a message|Message|Nhập tin nhắn|Tin nhắn') {$score+=80}
          if ($c.ControlType -eq $EditType) {$score+=90}
          elseif ($c.ControlType -eq [System.Windows.Automation.ControlType]::Document) {$score+=70}
          elseif ($c.ControlType -eq [System.Windows.Automation.ControlType]::Pane) {$score+=25}
          elseif ($c.ControlType -eq [System.Windows.Automation.ControlType]::Text) {$score+=15}
          if ($r.Bottom -gt ($w.Top+$w.Height*0.72)) {$score+=30}
          if ($r.Width -gt 180) {$score+=10}
          $score += [int]((($r.Left+$r.Right)/2-$w.Left)/$w.Width*15) + [int](($r.Top-$w.Top)/$w.Height*30)
          if ($score -gt 0) {[PSCustomObject]@{element=$e;score=$score;top=$r.Top}}
        }
      }
    } catch {}
  } | Sort-Object @{Expression={$_.score};Descending=$true},@{Expression={$_.top};Descending=$true})
  return @($scored | ForEach-Object {$_.element})
}
function Focus-Compose($Window, [bool]$DailyRecall=$false) {
  if ($script:manualDraftActive) {
    Foreground $Window
    $until=[DateTime]::UtcNow.AddSeconds(8)
    do {
      Assert-Focus $Window
      foreach ($control in @(Compose-Controls $Window | Select-Object -First 8)) {
        if (Is-MessageInput $Window $control) {
          $focus=Focus-MessageInput $Window $control
          if ($null -ne $focus) {return $focus}
        }
      }
      Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $until)
    throw 'Phone Link manual draft input is unavailable. Keep the conversation open and use Settings > Phone Link UI snapshot.'
  }
  if ($DailyRecall) {Wait-RecallFocus $Window 'loading the message field'} else {Foreground $Window}
  foreach ($e in @(Compose-Controls $Window | Select-Object -First 8)) {
    try {
      if(Is-MessageInput $Window $e){$focus=Focus-MessageInput $Window $e;if($null -ne $focus){return $focus}}
    } catch {}
  }
  # The original Python fallback uses coordinates relative to the Phone Link window.
  $w=$Window.Current.BoundingRectangle
  foreach ($y in @(0.84,0.87,0.89,0.92)) {
    foreach ($x in @(0.72,0.62,0.84)) {
      Assert-Focus $Window
      [void][LukNative]::SetCursorPos([int]($w.Left+$w.Width*$x),[int]($w.Top+$w.Height*$y))
      [LukNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
      [LukNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
      Start-Sleep -Milliseconds 120
      $focus=$AE::FocusedElement
      if(Is-MessageInput $Window $focus){return $focus}
    }
  }
  # Match Python's non-destructive Tab fallback; never Enter/Space during focus search.
  foreach ($key in @('{TAB}','{TAB}','{TAB}','+{TAB}','+{TAB}')) {
    Keys $Window $key 180
    $focus=$AE::FocusedElement
    if(Is-MessageInput $Window $focus){return $focus}
  }
  throw 'Could not focus the real Phone Link compose input. Capture the UI snapshot.'
}
function Find-SendButton($Window) {
  @(Elements $Window | Where-Object {
    try {
      $c=$_.Current
      -not $c.IsOffscreen -and $c.IsEnabled -and
        ($c.AutomationId -eq 'SendMessageButton' -or $c.Name -match '(?i)^(Send|Gửi|Enviar)$') -and
        ($c.ControlType -eq $ButtonType)
    } catch { $false }
  } | Select-Object -First 1)
}
function Count-MatchingMessages($Window,[string]$Expected) {
  $normalized=[string]$Expected
  $normalized=$normalized.Replace("`r`n","`n").Trim()
  $count = 0
  foreach($element in @(Elements $Window)) {
    try {
      if($element.Current.AutomationId -ne 'MessageBody') {continue}
      $value=(Value $element).Replace("`r`n","`n").Trim()
      if($value -ceq $normalized) {$count++}
    } catch {}
  }
  return $count
}
function Wait-SentMessage($Window,$Field,[string]$Expected,[int]$Seconds=10,[int]$PreviousMatches=-1) {
  $until=[DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    try {
      if ($PreviousMatches -ge 0) {
        if ((Count-MatchingMessages $Window $Expected) -gt $PreviousMatches) {return}
      } else {
        $value=(Value $Field).Replace("`r`n","`n").Trim()
        if ($value -eq '' -or (Count-MatchingMessages $Window $Expected) -gt 0) {return}
      }
    } catch [System.Windows.Automation.ElementNotAvailableException] {
      if ($PreviousMatches -lt 0) {return}
    } catch {}
    Start-Sleep -Milliseconds 200
  } while([DateTime]::UtcNow -lt $until)
  throw 'Phone Link did not confirm the message after Send. Inspect Phone Link before marking the SMS sent.'
}
function Is-Recipient($Window,$Element) {
  if ($null -eq $Element) {return $false}
  $c=$Element.Current;$w=$Window.Current.BoundingRectangle;$r=$c.BoundingRectangle
  return -not $c.IsOffscreen -and $c.IsEnabled -and $r.Top -lt ($w.Top+$w.Height*0.55) -and $r.Left -gt ($w.Left+$w.Width*0.25) -and $c.Name -notmatch '(?i)Search|Tìm kiếm' -and ($c.ControlType -eq $EditType -or $c.AutomationId -match '(?i)Recipient|Contact|ToTextBox')
}
function Open-PhoneLink([switch]$WaitForRecall) {
  Start-Process explorer.exe 'shell:AppsFolder\Microsoft.YourPhone_8wekyb3d8bbwe!App'
  $window = Wait-Window '(?i)Phone Link|Your Phone|Liên kết Điện thoại' 20
  if ($WaitForRecall) {Foreground $window -WaitForRecall}
  return $window
}
function Close-Window($Window) {
  try {
    $pattern = $Window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
    $pattern.Close()
  } catch {Trace 'Phone Link could not be closed; inspect it manually.'}
}
function Compose-Sms($Request) {
  if ([string]$Request.phone -notmatch '\d') {throw 'Missing phone number.'}
  if ([string]::IsNullOrWhiteSpace([string]$Request.message)) {throw 'The template message is empty.'}
  $bookingConfirmation = $Request.bookingConfirmation -eq $true
  $script:manualDraftActive = $Request.mode -eq 'draft' -and $Request.fd2 -eq $true
  $script:bookingConfirmationActive = $bookingConfirmation
  $script:bookingMessageStarted = $false
  $strictFocus = $Request.dailyRecall -eq $true -or $bookingConfirmation
  foreach ($old in @(Windows '(?i)Phone Link|Your Phone|Liên kết Điện thoại')) {Close-Window $old}
  Start-Sleep -Milliseconds 2000
  # Only retry startup. Once input starts, a failed attempt must never be replayed.
  try {$window = Open-PhoneLink -WaitForRecall:$strictFocus} catch {
    Trace 'Retrying Phone Link launch.'
    $window = Open-PhoneLink -WaitForRecall:$strictFocus
  }
  if (-not $strictFocus) {Foreground $window}
  $focusWindow = if ($strictFocus) {$window}
  Keys $window '{ESC}'
  $messages = @(Elements $window | Where-Object { ($_.Current.AutomationId -eq 'MessagingNodeAutomationId' -or $_.Current.Name -match '(?i)^(Messages|Tin nhắn|Mensajes)$') -and -not $_.Current.IsOffscreen })
  if ($messages.Count -gt 0) {Click-Element $messages[0] $focusWindow;Start-Sleep -Milliseconds 350}
  # Start a fresh conversation, preserving the same sequential workflow as Python.
  $new = @(Elements $window | Where-Object { ($_.Current.AutomationId -eq 'NewMessageButton' -or $_.Current.Name -match '(?i)^(New message|New Message|Tin nhắn mới|Nuevo mensaje)$') -and -not $_.Current.IsOffscreen })
  if ($new.Count -gt 0) {Click-Element $new[0] $focusWindow} else {Keys $window '^n' 700}
  Start-Sleep -Milliseconds 3000
  $window = Wait-Window '(?i)Phone Link|Your Phone|Liên kết Điện thoại' 8
  if ($strictFocus) {
    Wait-RecallFocus $window 'loading the recipient field'
    $focusWindow = $window
  } else {Assert-Focus $window}
  $recipient = $AE::FocusedElement
  if (-not (Is-Recipient $window $recipient)) {
    $wr=$window.Current.BoundingRectangle
    $recipientControls=@(Elements $window | Where-Object {
      Is-Recipient $window $_
    })
    if ($recipientControls.Count -eq 0) {throw 'New message did not focus a recipient input. Capture the UI snapshot.'}
    $recipient=$recipientControls[0];Click-Element $recipient $focusWindow
  }
  Paste $window ([string]$Request.phone)
  $expectedPhone = ([string]$Request.phone -replace '\D','')
  $actualPhone = (Value $recipient) -replace '\D',''
  if ($actualPhone.Length -eq 11 -and $actualPhone.StartsWith('1')) {$actualPhone=$actualPhone.Substring(1)}
  if ($actualPhone -ne $expectedPhone) {throw 'Could not verify the recipient number in Phone Link. No SMS sent.'}
  Keys $window '{ENTER}' 3000
  $window = Wait-Window '(?i)Phone Link|Your Phone|Liên kết Điện thoại' 8
  # The compose control can change after selecting a recipient. Refresh the entire UIA tree.
  $verified = $false
  for ($attempt=0; $attempt -lt 3; $attempt++) {
    $field = Focus-Compose $window $strictFocus
    if ($null -ne $field) {
      $field=Focus-MessageInput $window $field
      if ($null -eq $field) {throw 'Phone Link lost the compose input focus. No SMS sent.'}
      Assert-Focus $window
      # From this point, the booking message may exist in Phone Link. Any
      # subsequent failure needs review before another send attempt.
      if ($bookingConfirmation) { $script:bookingMessageStarted = $true }
      Paste $window ([string]$Request.message)
      $until = [DateTime]::UtcNow.AddSeconds(3)
      do {
        $fresh = @($field) + @(Compose-Controls $window)
        foreach ($candidate in $fresh) {
          $actual = (Value $candidate).Replace("`r`n","`n").Trim()
          $expected = ([string]$Request.message).Replace("`r`n","`n").Trim()
          if ($actual -ceq $expected) {$field=$candidate;$verified=$true;break}
        }
        if (-not $verified) {Start-Sleep -Milliseconds 160}
      } while (-not $verified -and [DateTime]::UtcNow -lt $until)
    }
    if ($verified) {break}
    Start-Sleep -Milliseconds 400
    $window = Wait-Window '(?i)Phone Link|Your Phone|Liên kết Điện thoại' 8
  }
  if (-not $verified) {throw 'Could not verify the complete template in the Phone Link compose field. Draft remains open; no Send pressed.'}
  Trace 'Recipient and complete message verified in Phone Link.'
  if ($Request.mode -eq 'send') {
    $field=Focus-MessageInput $window $field
    if ($null -eq $field) {throw 'Phone Link lost the verified compose input focus. No Send pressed.'}
    if ((Value $field).Replace("`r`n","`n").Trim() -cne ([string]$Request.message).Replace("`r`n","`n").Trim()) {throw 'The draft changed before Send. No Send pressed.'}
    $sendButton=Find-SendButton $window
    if ($sendButton.Count -eq 0) {throw 'Phone Link Send button is unavailable or disabled. No SMS sent.'}
    $previousMatches = if ($bookingConfirmation) {Count-MatchingMessages $window ([string]$Request.message)} else {-1}
    Click-Element $sendButton $window
    Wait-SentMessage $window $field ([string]$Request.message) -PreviousMatches $previousMatches
    Close-Window $window
    if ($bookingConfirmation) {return @{ok=$true;mode='send';status='submitted'}}
    return @{ok=$true;mode='send';status='needs-review'}
  }
  return @{ok=$true;mode='draft';verified=$true}
}
function Open-Patient($Request) {
  $patNum=([string]$Request.patNum).Trim()
  if ($patNum -notmatch '^[1-9]\d{0,17}$') {throw 'Open Dental View requires a valid Patient Number.'}

  # Wait for the actual Open Dental process, not another window with the same title.
  $apps=@(Get-Process -Name OpenDental -ErrorAction SilentlyContinue)
  if ($apps.Count -eq 0) {
    $shortcuts=@('C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Open Dental.lnk','C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Open Dental\Open Dental.lnk',"$env:USERPROFILE\Desktop\Open Dental.lnk",'C:\Users\Public\Desktop\Open Dental.lnk')
    $shortcut=$shortcuts | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1
    if (-not $shortcut) {throw 'Open Dental is not open and its shortcut was not found.'}
    Start-Process -FilePath $shortcut
  }
  $deadline=[DateTime]::UtcNow.AddSeconds(20)
  do {
    $apps=@(Get-Process -Name OpenDental -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne [IntPtr]::Zero})
    if ($apps.Count -gt 1) {throw 'More than one Open Dental window is open. Keep the correct database window open and try View again.'}
    if ($apps.Count -eq 1) {break}
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  if ($apps.Count -ne 1) {throw 'Open Dental is not ready. Open it and sign in before clicking View.'}
  $handle=[IntPtr]$apps[0].MainWindowHandle
  $window=$AE::FromHandle($handle)
  Foreground $window
  if ([LukNative]::GetForegroundWindow() -ne $handle -or -not $window.Current.IsEnabled) {
    throw 'Close any Open Dental dialog before clicking View.'
  }

  $buttons=@(Elements $window | Where-Object {
    $_.Current.Name.Trim() -eq 'Select Patient' -and $_.Current.IsEnabled -and
      -not $_.Current.IsOffscreen -and $_.Current.ControlType.ProgrammaticName -in @('ControlType.Button','ControlType.SplitButton')
  })
  if ($buttons.Count -gt 1) {throw 'Open Dental shows more than one Select Patient control. Open the patient manually by number.'}

  # Open Dental supports the clipboard form PatNum:<number> on Select Patient.
  $previous=[System.Windows.Forms.Clipboard]::GetDataObject()
  $lookup="PatNum:$patNum"
  try {
    Clipboard-Text $lookup
    if ([LukNative]::GetForegroundWindow() -ne $handle) {throw 'Focus moved away from Open Dental. View stopped.'}
    if ($buttons.Count -eq 1) {
      $invoke=$null
      if ($buttons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)) {
        $invoke.Invoke()
      } else {
        Click-Element $buttons[0] $window
      }
      Start-Sleep -Milliseconds 500
    } else {
      # Older custom toolbars may not expose Select Patient to UI Automation.
      Keys $window '^p' 650
    }
  } finally {
    try {
      if ([System.Windows.Forms.Clipboard]::GetText() -ceq $lookup) {
        if ($null -ne $previous) {[System.Windows.Forms.Clipboard]::SetDataObject($previous,$true)}
        else {[System.Windows.Forms.Clipboard]::Clear()}
      }
    } catch {}
  }
  if ([LukNative]::GetForegroundWindow() -ne $handle -or -not $window.Current.IsEnabled) {
    # Older versions can open the picker instead of consuming the clipboard.
    $pickers=@(Windows '^(?i:Select (?:a )?Patient)$' | Where-Object {$_.Current.ProcessId -eq $apps[0].Id})
    if ($pickers.Count -eq 1) {
      $picker=$pickers[0]
      Foreground $picker
      $controls=@(Elements $picker)
      $fields=@($controls | Where-Object {
        $_.Current.AutomationId -eq 'textPatNum' -and $_.Current.ControlType -eq $EditType -and
          $_.Current.IsEnabled -and -not $_.Current.IsOffscreen
      })
      $search=@($controls | Where-Object {
        ($_.Current.AutomationId -eq 'butSearch' -or $_.Current.Name -eq 'Search') -and
          $_.Current.ControlType -eq $ButtonType -and $_.Current.IsEnabled -and -not $_.Current.IsOffscreen
      })
      if ($fields.Count -eq 1 -and $search.Count -eq 1) {
        $valuePattern=$null
        if ($fields[0].TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$valuePattern) -and -not $valuePattern.Current.IsReadOnly) {
          $valuePattern.SetValue($patNum)
          if ((Value $fields[0]).Trim() -ceq $patNum) {
            Click-Element $search[0] $picker
            return @{ok=$true;mode='confirm-patient';patNum=$patNum}
          }
        }
      }
    }
    throw "Open Dental opened a dialog. Check it and confirm Patient #$patNum before continuing."
  }
  return @{ok=$true;mode='view-patient';patNum=$patNum}
}

$script:bookingConfirmationActive = $false
$script:bookingMessageStarted = $false
$script:manualDraftActive = $false
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  switch ($request.action) {
    'sms' { $result = Compose-Sms $request }
    'open-phone' { $window = Open-PhoneLink; Foreground $window; $result=@{ok=$true} }
    'view-patient' { $result = Open-Patient $request }
    'snapshot' {
      $window = Wait-Window '(?i)Phone Link|Your Phone|Liên kết Điện thoại' 5
      $items = @(Elements $window | ForEach-Object { $c=$_.Current; @{type=$c.ControlType.ProgrammaticName;id=$c.AutomationId;name=$c.Name;focused=$c.HasKeyboardFocus;focusable=$c.IsKeyboardFocusable;class=$c.ClassName;rect=$c.BoundingRectangle.ToString();offscreen=$c.IsOffscreen;enabled=$c.IsEnabled} })
      $result=@{ok=$true;windowRect=$window.Current.BoundingRectangle.ToString();elements=$items}
    }
    default {throw 'Unsupported native automation action.'}
  }
  $result | ConvertTo-Json -Depth 8 -Compress | Write-Output
  exit 0
} catch {
  $message=$_.Exception.Message
  $safeToRetryBooking=$script:bookingConfirmationActive -and -not $script:bookingMessageStarted -and
    $message -match 'Could not verify Phone Link focus while|Focus moved outside the target app|Phone Link lost .*focus'
  @{ok=$false;error=$message;safeToRetryBooking=$safeToRetryBooking} | ConvertTo-Json -Compress | Write-Output
  exit 1
}
