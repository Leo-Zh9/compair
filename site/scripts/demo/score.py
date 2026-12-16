import numpy as np
from scipy import signal
from scipy.io.wavfile import write
sr=48000; dur=38; N=sr*dur
s=np.zeros((N,2));mel=np.zeros_like(s);rng=np.random.default_rng(123)
S=np.sin;P=2*np.pi
def hz(n):return 440*2**((n-69)/12)
def ts(d):return np.arange(round(sr*d))/sr
def play(start,v,gain=1,pan=0,bus=s):
 i=round(start*sr); m=min(len(v),N-i)
 if m<=0:return
 bus[i:i+m]+=v[:m,None]*np.array([np.sqrt(1-pan),np.sqrt(1+pan)])*gain
def noise(t,band):
 return signal.sosfilt(signal.butter(2,band,btype='bandpass',fs=sr,output='sos'),rng.standard_normal(len(t)))
def note(at,n,vol=.13,pan=0,r=.32):
 t=ts(5*r);p=t*hz(n)*P
 v=S(p+.56*np.exp(-t*22)*S(2*p))+.28*S(p*2.001)*np.exp(-t*8)+.13*S(p*3.003)*np.exp(-t*11)+.055*S(4.9*p)*np.exp(-t*30)
 play(at,v*(1-np.exp(-t*350))*np.exp(-t/r),vol,pan,mel)
def swoop(at,sec=.48,g=.047,pan=-.25):
 t=ts(sec); x=t/sec; shape=np.exp(-((x-.68)/.22)**2)
 play(at-sec*.68,noise(t,[210,2100])*shape,g,pan)
 play(at-sec*.68,noise(t,[1300,7100])*shape*x**3,g*.66,-pan)
def snap(at):
 t=ts(.14)
 play(at,(.5*S(1220*P*t)+.17*S(2440*P*t)+.44*S(731*P*t)+.6*noise(t,[1700,7500]))*(1-np.exp(-1800*t))*np.exp(-t*160),.21)
 play(at+.042,noise(t,[1100,6000])*np.exp(-t*206),.146,.2)
def kick(at,g=.32):
 t=ts(.64);env=np.exp(-10*t)*(1-np.exp(-1500*t))
 play(at,S(P*(48*t+2.45*(1-np.exp(-t*45))))*env,g)
def hat(at,g,pan):
 t=ts(.16);play(at,noise(t,[7800,14600])*(1-np.exp(-2200*t))*np.exp(-t*62),g,pan)
def drum(at):
 t=ts(.2)
 play(at,(noise(t,[950,6100])+.4*S(194*t*P)*np.exp(-t*55))*np.exp(-t*24),.102)
 play(at+.014,noise(t,[2200,11000])*np.exp(-t*33),.056,-.45)
seq=[(38,[54,57,61,64]),(42,[52,56,57,61]),(33,[52,56,59,61]),(40,[52,56,59,66]),(38,[54,57,61,64]),(42,[52,56,57,61]),(33,[52,56,59,61]),(40,[52,56,59,66]),(38,[54,57,61,64]),(33,[52,56,59,61,64])]
seq=(seq[:8]*3)[:19]
for bar,(root,notes) in enumerate(seq):
 at=bar*2
 for i,n in enumerate(notes):
  t=ts(3.0);env=(1-np.exp(-t*6))*np.exp(-np.maximum(t-1.54,0)*3.65)
  for det in [-1,1]:
   ph=P*(hz(n)*t*(1+det*.002)+.025*S(2.8*t+i))
   play(at+i*.019,(S(ph)+.23*S(ph*2)+.11*S(ph*3))*env,.017,det*.78)
 for x,l,amp in [(0,.65,.16),(.777,.36,.096),(1.504,.29,.115)] if bar not in [0,9] else [(0,1.35,.15)]:
  t=ts(l+.38);ph=P*hz(root)*t
  play(at+x,(S(ph)+.29*S(2*ph)+.1*S(3*ph))*(1-np.exp(-t*45))*np.exp(-np.maximum(t-l+.18,0)*13),amp)
 if 1<=bar<=17:
  kick(at);kick(at+(.75 if bar%2 else 1.51),.215)
  if bar in (2,5,6):kick(at+1.75,.14)
  drum(at+1)
  for k in range(8):
   if k%2==0 and k%4==0:continue
   hat(at+k*.25+.009*(k%2),(.056 if k%2 else .021)*rng.uniform(.78,1.12),(-1)**k*.29)
  if bar in (2,4,7):hat(at+1.88,.032,.35)
 else:kick(at,.24)
 if bar<18:
  for i,k in enumerate([0,2,3,1,2,3,0,1]):
   if i in [2,5] or bar==0 and i%2==1:continue
   note(at+i*.25+.012*(i%2),notes[k]+12,.046 if i%2 else .061,(-1)**i*.36,.16)
for at,n in [(0,81),(.375,76),(1.25,73),(2,76),(2.75,73),(3.5,68),(4,71),(5.75,76),(6.5,71),(7.25,68),(8,73),(8.375,69),(9,76),(10.5,73),(11.25,68),(12,81),(12.375,76),(13.25,73),(14,76),(14.75,71),(15.5,68),(16,69),(16.75,73),(17.5,76),(18,69),(18.25,76),(18.5,83),(18.75,85)]:
 note(at,n,.107 if at<18 else .099,rng.uniform(-.16,.16),.37 if at<18 else .48)
for at,n in [(20,76),(20.75,73),(22,71),(22.75,68),(24,81),(24.375,76),(25.25,73),(26,76),(26.75,71),(27.5,68),(28,73),(28.375,69),(29,76),(30.5,73),(31.25,68),(32,81),(32.75,76),(33.5,73),(35.2,69),(35.45,76),(35.7,83),(35.95,85)]:
 note(at,n,.107,.1 if int(at)%2 else -.1,.4)
for at in (26.85,29.30):snap(at)
for at in (4,8,11.4,15,18.1,21.2,25.1,28.8,32.2,35.2):swoop(at,.64,.082,(-1)**int(at)*.35)
t=ts(dur)
for lag,v in [(.375,.22),(.75,.11),(1.125,.055)]:
 n=int(sr*lag);s[n:]+=mel[:-n,::-1]*v
for ch in range(2):
 tr=ts(1.66);imp=noise(tr,[560,5100])*np.exp(-tr*4.4)*(1-np.exp(-tr*70))
 imp=imp/np.linalg.norm(imp);s[:,ch]+=.18*signal.fftconvolve(mel[:,ch],imp)[:N]
s+=mel
s=signal.sosfilt(signal.butter(2,30,btype='highpass',fs=sr,output='sos'),s,axis=0)
s*=np.minimum(1,np.maximum(0,(dur-t)/1.65))[:,None]**1.5
s=.94*np.tanh(s*1.55)
write('cut/score.wav',sr,(s*32767).astype('int16'))
